import Foundation
import Capacitor

private let kMaxMiHttpResponseBytes = 16 * 1024 * 1024 // 16 MiB

private func isAllowedXiaomiUrl(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "https" else {
        return false
    }
    guard let host = url.host?.lowercased(), !host.isEmpty else {
        return false
    }
    return host == "xiaomi.com"
        || host.hasSuffix(".xiaomi.com")
        || host == "mi.com"
        || host.hasSuffix(".mi.com")
}

private func classifyUrlErrorPrefix(_ error: Error) -> String {
    let nsErr = error as NSError
    if nsErr.domain == NSURLErrorDomain {
        switch nsErr.code {
        case NSURLErrorTimedOut:
            return "[timeout] "
        case NSURLErrorNotConnectedToInternet,
             NSURLErrorNetworkConnectionLost,
             NSURLErrorCannotFindHost,
             NSURLErrorCannotConnectToHost,
             NSURLErrorDNSLookupFailed,
             NSURLErrorSecureConnectionFailed,
             NSURLErrorInternationalRoamingOff,
             NSURLErrorCallIsActive,
             NSURLErrorDataNotAllowed,
             NSURLErrorResourceUnavailable,
             NSURLErrorCannotLoadFromNetwork,
             NSURLErrorCancelled:
            return "[network] "
        default:
            break
        }
    }
    return ""
}

private final class MiTaskState {
    let call: CAPPluginCall
    let responseType: String
    var httpResponse: HTTPURLResponse?
    var data = Data()
    var blockedRedirect = false
    var oversized = false
    var timedOut = false
    var deadlineItem: DispatchWorkItem?

    init(call: CAPPluginCall, responseType: String) {
        self.call = call
        self.responseType = responseType
    }
}

/// Delegate that handles streaming byte-cap enforcement, total request deadlines,
/// and redirect control (either blocking redirects so JS inspects 3xx Location & Set-Cookie,
/// or validating allowed HTTPS Xiaomi hosts while stripping Cookie/Authorization across hosts).
private final class MiSessionDelegate: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
    private let disableRedirects: Bool
    private let lock = NSLock()
    private var states: [Int: MiTaskState] = [:]

    init(disableRedirects: Bool) {
        self.disableRedirects = disableRedirects
    }

    func register(task: URLSessionDataTask, call: CAPPluginCall, responseType: String, totalTimeoutSec: TimeInterval) {
        let taskId = task.taskIdentifier
        let state = MiTaskState(call: call, responseType: responseType)
        let deadlineItem = DispatchWorkItem { [weak self, weak task] in
            guard let self = self else { return }
            self.lock.lock()
            if let st = self.states[taskId] {
                st.timedOut = true
            }
            self.lock.unlock()
            task?.cancel()
        }
        state.deadlineItem = deadlineItem

        lock.lock()
        states[taskId] = state
        lock.unlock()

        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + totalTimeoutSec, execute: deadlineItem)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        if disableRedirects {
            completionHandler(nil)
            return
        }
        guard let nextUrl = request.url, isAllowedXiaomiUrl(nextUrl) else {
            lock.lock()
            states[task.taskIdentifier]?.blockedRedirect = true
            lock.unlock()
            completionHandler(nil)
            task.cancel()
            return
        }
        var sanitized = request
        let currentHost = (response.url ?? task.originalRequest?.url)?.host?.lowercased()
        let nextHost = nextUrl.host?.lowercased()
        if currentHost != nextHost {
            sanitized.setValue(nil, forHTTPHeaderField: "Cookie")
            sanitized.setValue(nil, forHTTPHeaderField: "Authorization")
        }
        completionHandler(sanitized)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let httpResponse = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        if httpResponse.expectedContentLength > Int64(kMaxMiHttpResponseBytes) {
            lock.lock()
            states[dataTask.taskIdentifier]?.oversized = true
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        lock.lock()
        states[dataTask.taskIdentifier]?.httpResponse = httpResponse
        lock.unlock()
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        var shouldCancel = false
        lock.lock()
        if let state = states[dataTask.taskIdentifier] {
            if state.data.count + data.count > kMaxMiHttpResponseBytes {
                state.oversized = true
                state.data.removeAll(keepingCapacity: false)
                shouldCancel = true
            } else {
                state.data.append(data)
            }
        }
        lock.unlock()
        if shouldCancel {
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let state = states.removeValue(forKey: task.taskIdentifier)
        lock.unlock()

        guard let state = state else { return }
        state.deadlineItem?.cancel()
        state.deadlineItem = nil

        if state.blockedRedirect {
            state.call.reject("Blocked redirect: MiHttp only allows HTTPS redirects to Xiaomi/Mi domains.")
            return
        }
        if state.oversized {
            state.call.reject("MiHttp response exceeded maximum size limit.")
            return
        }
        if state.timedOut {
            state.call.reject("MiHttp request failed: [timeout] Request exceeded total timeout limit.")
            return
        }
        if let error = error {
            let prefix = classifyUrlErrorPrefix(error)
            state.call.reject("MiHttp request failed: \(prefix)\(error.localizedDescription)", nil, error)
            return
        }

        guard let httpResponse = state.httpResponse ?? (task.response as? HTTPURLResponse) else {
            state.call.reject("MiHttp received non-HTTP response.")
            return
        }

        var headersOut: [String: String] = [:]
        var setCookies: [String] = []

        for (rawKey, rawVal) in httpResponse.allHeaderFields {
            let key = String(describing: rawKey).lowercased()
            let value = String(describing: rawVal)
            headersOut[key] = value
            if key == "set-cookie" && !value.isEmpty {
                setCookies.append(value)
            }
        }

        let payload: String
        if state.responseType == "bytes" {
            payload = state.data.base64EncodedString()
        } else {
            // Lossy UTF-8 decoding (matching Android/Web fetch) so non-UTF8 bytes never wipe the body.
            payload = String(decoding: state.data, as: UTF8.self)
        }

        state.call.resolve([
            "status": httpResponse.statusCode,
            "headers": headersOut,
            "setCookies": setCookies,
            "data": payload
        ])
    }
}

/// Lightweight native HTTP transport for Xiaomi Passport and Mi Fitness Cloud.
///
/// Reuses shared ephemeral `URLSession` pools (preserving HTTP/2 multiplexing & TLS
/// session reuse while keeping automatic cookies/caching disabled), enforces HTTPS +
/// Xiaomi host allowlists, strips cookies across hosts on redirect, enforces streaming
/// 16 MiB byte caps + total request deadlines, and emits locale-independent `[timeout]`
/// / `[network]` prefixes so JS retry logic works identically across all device locales.
@objc(MiHttpPlugin)
public class MiHttpPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MiHttpPlugin"
    public let jsName = "MiHttp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise)
    ]

    private let sessionLock = NSLock()
    private let blockingDelegate = MiSessionDelegate(disableRedirects: true)
    private let followingDelegate = MiSessionDelegate(disableRedirects: false)
    private var _blockingSession: URLSession?
    private var _followingSession: URLSession?

    private static func makeEphemeralConfig() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.httpMaximumConnectionsPerHost = 8
        config.timeoutIntervalForResource = 60
        return config
    }

    private func getSession(disableRedirects: Bool) -> URLSession {
        sessionLock.lock()
        defer { sessionLock.unlock() }
        if disableRedirects {
            if let existing = _blockingSession { return existing }
            let created = URLSession(
                configuration: MiHttpPlugin.makeEphemeralConfig(),
                delegate: blockingDelegate,
                delegateQueue: nil
            )
            _blockingSession = created
            return created
        } else {
            if let existing = _followingSession { return existing }
            let created = URLSession(
                configuration: MiHttpPlugin.makeEphemeralConfig(),
                delegate: followingDelegate,
                delegateQueue: nil
            )
            _followingSession = created
            return created
        }
    }

    deinit {
        _blockingSession?.finishTasksAndInvalidate()
        _followingSession?.finishTasksAndInvalidate()
    }

    @objc public func request(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"), let url = URL(string: urlString) else {
            call.reject("Missing or invalid url parameter.")
            return
        }
        guard isAllowedXiaomiUrl(url) else {
            call.reject("Blocked URL: MiHttp only allows HTTPS requests to Xiaomi/Mi domains.")
            return
        }

        let method = (call.getString("method") ?? "GET").uppercased()
        let reqHeaders = call.getObject("headers") ?? [:]
        let body = call.getString("body")
        let disableRedirects = call.getBool("disableRedirects") ?? false
        let responseType = (call.getString("responseType") ?? "text").lowercased()
        let timeoutMs = call.getDouble("timeoutMs") ?? 30000.0
        let timeoutSec = max(1.0, timeoutMs / 1000.0)

        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.timeoutInterval = timeoutSec
        urlRequest.httpShouldHandleCookies = false
        urlRequest.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData

        for (key, value) in reqHeaders {
            if let str = value as? String {
                urlRequest.setValue(str, forHTTPHeaderField: key)
            } else {
                urlRequest.setValue(String(describing: value), forHTTPHeaderField: key)
            }
        }

        if let body = body, ["POST", "PUT", "PATCH", "DELETE"].contains(method) {
            urlRequest.httpBody = body.data(using: .utf8)
        }

        let session = getSession(disableRedirects: disableRedirects)
        let delegate = disableRedirects ? blockingDelegate : followingDelegate
        let task = session.dataTask(with: urlRequest)
        delegate.register(task: task, call: call, responseType: responseType, totalTimeoutSec: timeoutSec + 1.0)
        task.resume()
    }
}
