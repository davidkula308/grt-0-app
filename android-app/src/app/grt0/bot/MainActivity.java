package app.grt0.bot;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

public class MainActivity extends Activity {
    private static final String TAG = "GRT0";
    private static final String START_URL = "https://grt-0-app.vercel.app/";
    private static final String[] APP_HOSTS = {"grt-0-app.vercel.app", "v0-botstore.vercel.app"};

    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            setUpWebView(savedInstanceState);
        } catch (Throwable error) {
            // A device with a missing or broken WebView must still open the app,
            // so fall back to the system browser instead of crashing.
            Log.e(TAG, "In-app WebView unavailable, falling back to the browser.", error);
            webView = null;
            openInBrowserOrShowFallback();
        }
    }

    private void setUpWebView(Bundle savedInstanceState) {
        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(0xF3, 0xF7, 0xFA));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportZoom(false);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, false);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl());
            }
        });

        // File downloads (such as the APK link) are handed to the system browser,
        // because a plain WebView cannot save downloads on its own.
        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimeType, long contentLength) {
                openExternally(Uri.parse(url));
            }
        });

        setContentView(webView);
        if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null) {
            return;
        }
        webView.loadUrl(START_URL);
    }

    private boolean handleUrl(Uri uri) {
        String host = uri.getHost();
        if ("https".equals(uri.getScheme()) && host != null) {
            for (String allowed : APP_HOSTS) {
                if (allowed.equalsIgnoreCase(host)) return false;
            }
        }
        openExternally(uri);
        return true;
    }

    private void openExternally(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // No browser installed; stay in the app.
        }
    }

    private void openInBrowserOrShowFallback() {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(START_URL));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            finish();
            return;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // No browser either: show the address so the screen is not blank.
        }
        TextView notice = new TextView(this);
        notice.setText(START_URL);
        notice.setGravity(Gravity.CENTER);
        notice.setTextColor(Color.rgb(0x10, 0x2A, 0x33));
        notice.setTextSize(16);
        setContentView(notice);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
