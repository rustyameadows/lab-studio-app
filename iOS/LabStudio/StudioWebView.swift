import SwiftUI
import UIKit
import WebKit

struct StudioWebView: UIViewRepresentable {
    let session: StudioConnection.Session
    let online: Bool
    let reconnectToken: UUID
    let onPageFailure: (any Error) -> Void
    let onDownload: (StudioExport) -> Void
    let onDownloadFailure: (any Error) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        configuration.allowsInlineMediaPlayback = true
        configuration.userContentController.addUserScript(
            WKUserScript(source: Self.bridge(for: session.identity), injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.keyboardDismissMode = .interactive
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let coordinator = context.coordinator
        let availabilityChanged = coordinator.parent.online != online
        let shouldRetry = coordinator.parent.reconnectToken != reconnectToken
        coordinator.parent = self
        if availabilityChanged { coordinator.updateAvailability(web) }
        if online && (coordinator.needsInitialLoad || (shouldRetry && coordinator.needsRecovery)) {
            coordinator.load(web)
        }
    }

    private static func bridge(for identity: StudioIdentity) -> String {
        // The endpoint validates that the identity is a UUID before it reaches the document.
        let id = identity.studioID.map { "\"\($0)\"" } ?? "null"
        return #"""
        (() => {
          const studioID = \#(id);
          let online = true;
          let savedFocus;
          window.labStudioPhoneOnline = (value) => {
            online = value;
            const root = document.documentElement;
            if (!root || root.inert === !online) return;
            if (!online) savedFocus = document.activeElement;
            for (const dialog of document.querySelectorAll("dialog")) dialog.inert = !online;
            root.inert = !online;
            if (online) {
              if (savedFocus?.isConnected) savedFocus.focus({ preventScroll: true });
              savedFocus = null;
            }
          };
          const fetchFromPage = window.fetch;
          const reply = (status, body) => Promise.resolve(new Response(JSON.stringify(body), {
            status, headers: { "Content-Type": "application/json" }
          }));
          window.fetch = function(input, options) {
            const address = new URL(input instanceof Request ? input.url : input, location.href);
            if (address.origin !== location.origin || !address.pathname.startsWith("/api/v1/"))
              return fetchFromPage.call(window, input, options);
            if (!online) return reply(503, { error: "Reconnect to continue." });
            const method = (options?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
            if (address.pathname === "/api/v1/slicer")
              return method === "GET" ? reply(200, { name: null }) :
                reply(403, { error: "Download the file to share it with a slicer." });
            if (method === "GET") return fetchFromPage.call(window, input, options);
            const headers = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined));
            if (studioID) headers.set("X-Lab-Studio-ID", studioID);
            return fetchFromPage.call(window, input, { ...options, headers, redirect: "error" });
          };
        })();
        """#
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKDownloadDelegate {
        var parent: StudioWebView
        private(set) var needsInitialLoad = true
        private(set) var needsRecovery = false
        private var downloads: [ObjectIdentifier: StudioExport] = [:]

        init(parent: StudioWebView) {
            self.parent = parent
        }

        func load(_ web: WKWebView) {
            needsInitialLoad = false
            needsRecovery = false
            let endpoint = parent.session.endpoint
            let address = web.url.flatMap { endpoint.contains($0) ? $0 : nil } ?? endpoint.origin
            web.load(URLRequest(url: address))
        }

        func updateAvailability(_ web: WKWebView) {
            let online = parent.online ? "true" : "false"
            web.evaluateJavaScript("window.labStudioPhoneOnline?.(\(online));")
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            needsRecovery = false
            updateAvailability(webView)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            fail(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
            fail(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            fail(StudioPageIssue.interrupted)
        }

        private func fail(_ error: any Error) {
            if (error as? URLError)?.code == .cancelled { return }
            let reason = error as NSError
            // WebKit reports this legacy policy-cancellation code when a navigation becomes a download.
            if reason.domain == "WebKitErrorDomain", reason.code == 102 { return }
            needsRecovery = true
            parent.onPageFailure(error)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            let endpoint = parent.session.endpoint
            if url.scheme == "blob", action.shouldPerformDownload,
               let embeddedOrigin = URL(string: String(url.absoluteString.dropFirst("blob:".count))),
               endpoint.contains(embeddedOrigin) {
                return .download
            }
            if endpoint.contains(url) {
                if action.shouldPerformDownload { return .download }
                if action.targetFrame == nil {
                    webView.load(action.request)
                    return .cancel
                }
                return .allow
            }
            if action.navigationType == .linkActivated, ["https", "http"].contains(url.scheme ?? "") {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }

        func webView(_ webView: WKWebView, decidePolicyFor result: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            guard let url = result.response.url, parent.session.endpoint.contains(url) else { return .cancel }
            if let http = result.response as? HTTPURLResponse {
                if result.isForMainFrame, !(200...299).contains(http.statusCode) {
                    fail(StudioPageIssue.unavailable)
                    return .cancel
                }
                let disposition = http.value(forHTTPHeaderField: "Content-Disposition") ?? ""
                if disposition.lowercased().hasPrefix("attachment") { return .download }
            }
            return result.canShowMIMEType ? .allow : .download
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String) async -> URL? {
            do {
                let export = try StudioExport(suggestedFilename: suggestedFilename)
                downloads[ObjectIdentifier(download)] = export
                return export.url
            } catch {
                parent.onDownloadFailure(error)
                return nil
            }
        }

        func download(_ download: WKDownload, decidedPolicyForHTTPRedirection response: HTTPURLResponse,
                      newRequest request: URLRequest) async -> WKDownload.RedirectPolicy {
            guard let url = request.url, parent.session.endpoint.contains(url) else { return .cancel }
            return .allow
        }

        func downloadDidFinish(_ download: WKDownload) {
            if let export = downloads.removeValue(forKey: ObjectIdentifier(download)) { parent.onDownload(export) }
        }

        func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
            downloads.removeValue(forKey: ObjectIdentifier(download))?.remove()
            if (error as? URLError)?.code != .cancelled { parent.onDownloadFailure(error) }
        }
    }
}

private enum StudioPageIssue: LocalizedError {
    case interrupted, unavailable

    var errorDescription: String? {
        switch self {
        case .interrupted: "Lab Studio’s web view closed unexpectedly."
        case .unavailable: "The studio couldn’t load this page."
        }
    }
}

struct StudioExport: Identifiable {
    let id = UUID()
    let url: URL

    init(suggestedFilename: String) throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: id.uuidString, directoryHint: .isDirectory)
        let filename = (suggestedFilename as NSString).lastPathComponent
        let usable = !["", ".", ".."].contains(filename) && filename.utf8.count <= 240
        url = folder.appending(path: usable ? filename : "Lab Studio export", directoryHint: .notDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    }

    func remove() {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}

struct StudioShareSheet: UIViewControllerRepresentable {
    let export: StudioExport

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let share = UIActivityViewController(activityItems: [export.url], applicationActivities: nil)
        share.completionWithItemsHandler = { [url = export.url] _, _, _, _ in
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
        }
        return share
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
