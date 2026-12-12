package dev.cmwang.mibandpulse;

import android.util.Base64;
import androidx.annotation.NonNull;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.ConnectException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.ConnectionPool;
import okhttp3.CookieJar;
import okhttp3.Dispatcher;
import okhttp3.Headers;
import okhttp3.HttpUrl;
import okhttp3.Interceptor;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Lightweight native HTTP transport for Xiaomi Passport and Mi Fitness Cloud.
 *
 * Enforces HTTPS + Xiaomi/Mi domain allowlists, strips Cookie/Authorization across
 * host redirects, preserves Xiaomi's `&&&START&&&{...}` prefix and 64-bit nonces
 * verbatim, uses `CookieJar.NO_COOKIES`, and caps response body size.
 */
@CapacitorPlugin(name = "MiHttp")
public class MiHttpPlugin extends Plugin {

    private static final int MAX_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MiB
    private static final int MAX_REDIRECT_HOPS = 10;

    private static final OkHttpClient BASE_CLIENT = createBaseClient();

    private static OkHttpClient createBaseClient() {
        Dispatcher dispatcher = new Dispatcher();
        dispatcher.setMaxRequestsPerHost(8);
        return new OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .connectionPool(new ConnectionPool(8, 5, TimeUnit.MINUTES))
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();
    }

    private static String classifyIoExceptionPrefix(IOException ex) {
        if (ex instanceof SocketTimeoutException) {
            return "[timeout] ";
        }
        if (ex instanceof InterruptedIOException) {
            String msg = ex.getMessage();
            if (msg != null && msg.toLowerCase(Locale.ROOT).contains("timeout")) {
                return "[timeout] ";
            }
            return "[network] ";
        }
        if (
            ex instanceof UnknownHostException ||
            ex instanceof ConnectException ||
            ex instanceof SocketException ||
            ex instanceof EOFException ||
            ex instanceof SSLException
        ) {
            return "[network] ";
        }
        String simpleName = ex.getClass().getSimpleName();
        if ("StreamResetException".equals(simpleName) || "ConnectionShutdownException".equals(simpleName)) {
            return "[network] ";
        }
        return "";
    }

    private static boolean isAllowedXiaomiUrl(HttpUrl url) {
        if (url == null || !"https".equalsIgnoreCase(url.scheme())) {
            return false;
        }
        String host = url.host().toLowerCase(Locale.ROOT);
        return (
            "xiaomi.com".equals(host) ||
            host.endsWith(".xiaomi.com") ||
            "mi.com".equals(host) ||
            host.endsWith(".mi.com")
        );
    }

    /**
     * Application interceptor that follows HTTP 3xx redirects safely:
     * - Rejects redirects to non-HTTPS or non-Xiaomi/Mi hosts.
     * - Strips `Cookie` and `Authorization` headers when redirecting across hosts.
     */
    private static final Interceptor SAFE_REDIRECT_INTERCEPTOR = new Interceptor() {
        @NonNull
        @Override
        public Response intercept(@NonNull Chain chain) throws IOException {
            Request current = chain.request();
            Response response = chain.proceed(current);

            for (int hop = 0; hop < MAX_REDIRECT_HOPS; hop++) {
                int code = response.code();
                if (code != 301 && code != 302 && code != 303 && code != 307 && code != 308) {
                    return response;
                }
                String location = response.header("Location");
                if (location == null || location.isEmpty()) {
                    return response;
                }
                HttpUrl nextUrl = current.url().resolve(location);
                if (!isAllowedXiaomiUrl(nextUrl)) {
                    response.close();
                    throw new IOException("Blocked redirect to non-allowlisted host.");
                }

                Request.Builder nextBuilder = current.newBuilder().url(nextUrl);
                if (!current.url().host().equalsIgnoreCase(nextUrl.host())) {
                    nextBuilder.removeHeader("Cookie");
                    nextBuilder.removeHeader("Authorization");
                }
                if (code == 303 || ((code == 301 || code == 302) && !"GET".equals(current.method()) && !"HEAD".equals(current.method()))) {
                    nextBuilder.method("GET", null);
                    nextBuilder.removeHeader("Content-Length");
                    nextBuilder.removeHeader("Content-Type");
                }

                response.close();
                current = nextBuilder.build();
                response = chain.proceed(current);
            }
            return response;
        }
    };

    private static byte[] readBoundedBytes(ResponseBody body) throws IOException {
        if (body == null) return new byte[0];
        long contentLength = body.contentLength();
        if (contentLength > MAX_RESPONSE_BYTES) {
            throw new IOException("Response body exceeded maximum allowed size.");
        }
        try (InputStream in = body.byteStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int total = 0;
            int read;
            while ((read = in.read(buf)) != -1) {
                total += read;
                if (total > MAX_RESPONSE_BYTES) {
                    throw new IOException("Response body exceeded maximum allowed size.");
                }
                out.write(buf, 0, read);
            }
            return out.toByteArray();
        }
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String urlString = call.getString("url");
        if (urlString == null || urlString.isEmpty()) {
            call.reject("Missing required url parameter.");
            return;
        }

        final HttpUrl parsedUrl = HttpUrl.parse(urlString);
        if (!isAllowedXiaomiUrl(parsedUrl)) {
            call.reject("Blocked URL: MiHttp only allows HTTPS requests to Xiaomi/Mi domains.");
            return;
        }

        final String rawMethod = call.getString("method", "GET");
        final String method = (rawMethod != null && !rawMethod.isEmpty())
            ? rawMethod.toUpperCase(Locale.ROOT)
            : "GET";
        final JSObject reqHeaders = call.getObject("headers", new JSObject());
        final String body = call.getString("body");
        final boolean disableRedirects = Boolean.TRUE.equals(call.getBoolean("disableRedirects", false));
        final String rawResponseType = call.getString("responseType", "text");
        final String responseType = rawResponseType != null ? rawResponseType : "text";
        final Integer rawTimeout = call.getInt("timeoutMs", 30000);
        final int timeoutMs = rawTimeout != null && rawTimeout > 0 ? rawTimeout : 30000;

        try {
            Request.Builder reqBuilder = new Request.Builder().url(parsedUrl);

            if (reqHeaders != null) {
                Iterator<String> keys = reqHeaders.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = reqHeaders.getString(key);
                    if (value != null) {
                        reqBuilder.header(key, value);
                    }
                }
            }

            RequestBody requestBody = null;
            if ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method)) {
                byte[] payload = body != null ? body.getBytes(StandardCharsets.UTF_8) : new byte[0];
                requestBody = RequestBody.create(payload, null);
            } else if ("DELETE".equals(method) && body != null) {
                requestBody = RequestBody.create(body.getBytes(StandardCharsets.UTF_8), null);
            }
            reqBuilder.method(method, requestBody);

            OkHttpClient.Builder clientBuilder = BASE_CLIENT.newBuilder()
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS);
            if (!disableRedirects) {
                clientBuilder.addInterceptor(SAFE_REDIRECT_INTERCEPTOR);
            }
            OkHttpClient client = clientBuilder.build();

            client.newCall(reqBuilder.build()).enqueue(new Callback() {
                @Override
                public void onFailure(@NonNull Call httpCall, @NonNull IOException ex) {
                    String prefix = classifyIoExceptionPrefix(ex);
                    String detail = ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName();
                    call.reject("MiHttp request failed: " + prefix + ex.getClass().getSimpleName() + ": " + detail, ex);
                }

                @Override
                public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                    JSObject result;
                    try (Response res = response) {
                        int status = res.code();
                        byte[] responseBytes = readBoundedBytes(res.body());

                        JSObject headersOut = new JSObject();
                        JSArray setCookies = new JSArray();

                        Headers resHeaders = res.headers();
                        for (String name : resHeaders.names()) {
                            List<String> values = resHeaders.values(name);
                            if (values.isEmpty()) continue;

                            String lowerKey = name.toLowerCase(Locale.ROOT);
                            if ("set-cookie".equals(lowerKey)) {
                                for (String cookieLine : values) {
                                    if (cookieLine != null && !cookieLine.isEmpty()) {
                                        setCookies.put(cookieLine);
                                    }
                                }
                            }

                            StringBuilder joined = new StringBuilder();
                            for (int i = 0; i < values.size(); i++) {
                                if (i > 0) joined.append(", ");
                                joined.append(values.get(i));
                            }
                            headersOut.put(lowerKey, joined.toString());
                        }

                        result = new JSObject();
                        result.put("status", status);
                        result.put("headers", headersOut);
                        result.put("setCookies", setCookies);
                        if ("bytes".equalsIgnoreCase(responseType)) {
                            result.put("data", Base64.encodeToString(responseBytes, Base64.NO_WRAP));
                        } else {
                            result.put("data", new String(responseBytes, StandardCharsets.UTF_8));
                        }
                    } catch (IOException ex) {
                        String prefix = classifyIoExceptionPrefix(ex);
                        String detail = ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName();
                        call.reject("MiHttp request failed: " + prefix + ex.getClass().getSimpleName() + ": " + detail, ex);
                        return;
                    } catch (Exception ex) {
                        call.reject("MiHttp request failed: " + ex.getClass().getSimpleName() + ": " + ex.getMessage(), ex);
                        return;
                    }
                    call.resolve(result);
                }
            });
        } catch (Exception ex) {
            call.reject("MiHttp request failed: " + ex.getMessage(), ex);
        }
    }
}
