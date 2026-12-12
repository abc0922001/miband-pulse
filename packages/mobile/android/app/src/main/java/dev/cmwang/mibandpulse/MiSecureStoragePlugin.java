package dev.cmwang.mibandpulse;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.ProviderException;
import java.security.UnrecoverableEntryException;
import java.security.UnrecoverableKeyException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware-backed Android Keystore AES-256-GCM credential storage.
 *
 * Fails closed on any Keystore/cipher failure instead of silently falling back to
 * plaintext SharedPreferences or swallowing write errors.
 */
@CapacitorPlugin(name = "MiSecureStorage")
public class MiSecureStoragePlugin extends Plugin {

    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "miband_pulse_creds_aes256_gcm_v1";
    private static final String PREFS_NAME = "miband_pulse_secure_v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int GCM_IV_LEN = 12;

    private synchronized SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator keyGen = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGen.init(spec);
        return keyGen.generateKey();
    }

    private synchronized SecretKey regenerateSecretKeyAndResetPrefs() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            ks.deleteEntry(KEY_ALIAS);
        }
        getPrefs().edit().clear().commit();
        KeyGenerator keyGen = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGen.init(spec);
        return keyGen.generateKey();
    }

    private boolean encryptAndStore(String key, String value, SecretKey secretKey) throws Exception {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, secretKey);
        byte[] iv = cipher.getIV();
        byte[] cipherBytes = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        String encoded =
            "v1:" +
            Base64.encodeToString(iv, Base64.NO_WRAP) +
            ":" +
            Base64.encodeToString(cipherBytes, Base64.NO_WRAP);
        return getPrefs().edit().putString(key, encoded).commit();
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing required key parameter.", "INVALID_ARGUMENT");
            return;
        }
        String encoded = getPrefs().getString(key, null);
        if (encoded == null) {
            call.reject("Key not found.", "NOT_FOUND");
            return;
        }
        try {
            String[] parts = encoded.split(":", 3);
            if (parts.length != 3 || !"v1".equals(parts[0])) {
                call.reject("Corrupted encrypted entry.", "STORAGE_ERROR");
                return;
            }
            byte[] iv = Base64.decode(parts[1], Base64.NO_WRAP);
            byte[] cipherBytes = Base64.decode(parts[2], Base64.NO_WRAP);
            if (iv.length != GCM_IV_LEN || cipherBytes.length < 16) {
                call.reject("Invalid encrypted payload.", "STORAGE_ERROR");
                return;
            }
            SecretKey secretKey = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plainBytes = cipher.doFinal(cipherBytes);
            JSObject ret = new JSObject();
            ret.put("value", new String(plainBytes, StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Keystore decryption failed: " + ex.getMessage(), "KEYSTORE_ERROR", ex);
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("Missing required key or value parameter.", "INVALID_ARGUMENT");
            return;
        }
        try {
            SecretKey secretKey = getOrCreateSecretKey();
            boolean committed = encryptAndStore(key, value, secretKey);
            if (!committed) {
                call.reject("Failed to commit encrypted credential.", "STORAGE_ERROR");
                return;
            }
            JSObject ret = new JSObject();
            ret.put("value", true);
            call.resolve(ret);
        } catch (
            UnrecoverableEntryException
            | InvalidKeyException
            | KeyStoreException
            | ProviderException keyEx
        ) {
            // Recover once if Android Keystore invalidated the alias (e.g. lockscreen/OS upgrade),
            // wiping stale undecryptable entries and retrying with a freshly generated hardware key.
            try {
                SecretKey freshKey = regenerateSecretKeyAndResetPrefs();
                boolean committed = encryptAndStore(key, value, freshKey);
                if (!committed) {
                    call.reject("Failed to commit encrypted credential.", "STORAGE_ERROR");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("value", true);
                call.resolve(ret);
            } catch (Exception retryEx) {
                call.reject(
                    "Keystore encryption failed after key reset: " + retryEx.getMessage(),
                    "KEYSTORE_ERROR",
                    retryEx
                );
            }
        } catch (Exception ex) {
            call.reject("Keystore encryption failed: " + ex.getMessage(), "KEYSTORE_ERROR", ex);
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing required key parameter.", "INVALID_ARGUMENT");
            return;
        }
        boolean committed = getPrefs().edit().remove(key).commit();
        if (!committed) {
            call.reject("Failed to remove encrypted credential.", "STORAGE_ERROR");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("value", true);
        call.resolve(ret);
    }
}
