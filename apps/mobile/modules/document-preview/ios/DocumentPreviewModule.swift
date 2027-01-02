import ExpoModulesCore
import PDFKit
import UIKit

public class DocumentPreviewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DocumentPreview")

    AsyncFunction("renderPage") { (uri: String, pageIndex: Int) -> [String: Any] in
      // Only short-lived plaintext copies materialized by the vault may be rendered.
      guard let source = try? VaultPaths.viewFile(uri),
        let document = PDFDocument(url: source), !document.isLocked,
        pageIndex >= 0, pageIndex < document.pageCount,
        let page = document.page(at: pageIndex)
      else { throw PreviewError.invalidDocument }

      let bounds = page.bounds(for: .mediaBox)
      guard bounds.width > 0, bounds.height > 0 else { throw PreviewError.invalidDocument }
      // Render at scale 1 so pixel dimensions match Android (max 1600 px) regardless of screen scale.
      let isSideways = page.rotation % 180 != 0
      let size = isSideways ? CGSize(width: bounds.height, height: bounds.width) : bounds.size
      let ratio = min(1600 / size.width, 1600 / size.height)
      let targetSize = CGSize(
        width: max(1, (size.width * ratio).rounded()),
        height: max(1, (size.height * ratio).rounded())
      )
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = true
      let image = UIGraphicsImageRenderer(size: targetSize, format: format).image { context in
        UIColor.white.setFill()
        context.fill(CGRect(origin: .zero, size: targetSize))
        let cg = context.cgContext
        cg.translateBy(x: 0, y: targetSize.height)
        cg.scaleBy(x: ratio, y: -ratio)
        page.draw(with: .mediaBox, to: cg)
      }
      guard let data = image.pngData() else { throw PreviewError.invalidDocument }
      let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("document-previews")
      try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
      let output = cache.appendingPathComponent(UUID().uuidString + ".png")
      try data.write(to: output, options: [.atomic, .completeFileProtection])
      return ["uri": output.absoluteString, "pageCount": document.pageCount, "text": page.string ?? ""]
    }
  }
}

private enum PreviewError: Error {
  case invalidDocument
}
