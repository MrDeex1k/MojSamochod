import ExpoModulesCore
import UniformTypeIdentifiers
import UIKit

private let bookmarkPrefix = "document-bookmark:"

public class DocumentImportModule: Module {
  @MainActor private var selection: DocumentSelection?

  public func definition() -> ModuleDefinition {
    Name("DocumentImport")

    AsyncFunction("pick") { (limit: Int, promise: Promise) in
      MainActor.assumeIsolated {
        guard self.selection == nil, let host = self.appContext?.utilities?.currentViewController() else {
          promise.reject("ERR_DOCUMENT_PICKER", "Document picker is unavailable")
          return
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.pdf, .jpeg, .png], asCopy: false)
        let selection = DocumentSelection(limit: limit, promise: promise) { self.selection = nil }
        self.selection = selection
        picker.delegate = selection
        picker.modalPresentationStyle = .pageSheet
        picker.presentationController?.delegate = selection
        host.present(picker, animated: true)
      }
    }.runOnQueue(.main)
  }
}

@MainActor private final class DocumentSelection: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  let limit: Int
  let promise: Promise
  let finish: () -> Void
  init(limit: Int, promise: Promise, finish: @escaping () -> Void) {
    self.limit = limit
    self.promise = promise
    self.finish = finish
  }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { cancel() }
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { cancel() }
  private func cancel() {
    promise.resolve(["kind": "cancelled"])
    finish()
  }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    defer { finish() }
    guard let url = urls.first else { promise.resolve(["kind": "cancelled"]); return }
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    do {
      let values = try? url.resourceValues(forKeys: [.contentTypeKey, .fileSizeKey])
      guard let mime = (values?.contentType ?? UTType(filenameExtension: url.pathExtension))?.preferredMIMEType,
        ["application/pdf", "image/jpeg", "image/png"].contains(mime) else {
        promise.resolve(["kind": "unsupported"]); return
      }
      if let size = values?.fileSize, size == 0 || size > limit {
        promise.resolve(["kind": "invalid-size"]); return
      }
      let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
      promise.resolve(["kind": "selected", "document": ["mimeType": mime, "name": url.lastPathComponent, "uri": bookmarkPrefix + bookmark.base64EncodedString()]] as [String: Any])
    } catch {
      promise.reject("ERR_DOCUMENT_PICKER", error.localizedDescription)
    }
  }
}
