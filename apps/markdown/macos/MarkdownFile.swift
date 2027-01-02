import AppKit
import UniformTypeIdentifiers

/// Only a system picker or Finder grants access to a file. The page supplies
/// content, never a filesystem path. File operations run on a serial queue.
final class MarkdownFile {
  typealias Reply = (Any?, String?) -> Void
  private let queue = DispatchQueue(label: "com.reha.markdown.file", qos: .userInitiated)
  private var file: URL?
  private var saved: Data?
  private let types = ["md", "markdown"].compactMap { UTType(filenameExtension: $0) }

  func reset(_ reply: @escaping Reply) {
    queue.async {
      self.file = nil
      self.saved = nil
      DispatchQueue.main.async { reply(nil, nil) }
    }
  }

  func open(_ requested: URL?, in window: NSWindow, reply: @escaping Reply) {
    if let requested {
      read(requested, reply: reply)
      return
    }
    let panel = NSOpenPanel()
    panel.allowedContentTypes = types
    panel.allowsMultipleSelection = false
    panel.beginSheetModal(for: window) { result in
      guard result == .OK, let url = panel.url else {
        reply(nil, nil)
        return
      }
      self.read(url, reply: reply)
    }
  }

  private func read(_ url: URL, reply: @escaping Reply) {
    queue.async {
      do {
        guard url.isFileURL, ["md", "markdown"].contains(url.pathExtension.lowercased()) else {
          throw CocoaError(.fileReadUnsupportedScheme)
        }
        let data = try Data(contentsOf: url)
        guard let content = String(data: data, encoding: .utf8) else {
          throw CocoaError(.fileReadInapplicableStringEncoding)
        }
        self.file = url
        self.saved = data
        DispatchQueue.main.async {
          reply(["name": url.lastPathComponent, "content": content], nil)
        }
      } catch CocoaError.fileReadUnsupportedScheme, CocoaError.fileReadInapplicableStringEncoding {
        DispatchQueue.main.async {
          reply(nil, "无法打开文件：仅支持 UTF-8 编码的 Markdown 文件，选择其他文件重试。")
        }
      } catch {
        DispatchQueue.main.async {
          reply(nil, "无法读取文件，检查文件是否存在且有读取权限后重试。")
        }
      }
    }
  }

  func save(_ content: String, asCopy: Bool, in window: NSWindow, reply: @escaping Reply) {
    queue.async {
      let current = self.file
      if !asCopy, let current {
        self.write(content, to: current, checkOriginal: true, reply: reply)
        return
      }
      DispatchQueue.main.async {
        let panel = NSSavePanel()
        panel.allowedContentTypes = self.types
        if asCopy, let current {
          panel.nameFieldStringValue =
            current.deletingPathExtension().lastPathComponent + " 副本." + current.pathExtension
        } else {
          panel.nameFieldStringValue = current?.lastPathComponent ?? "未命名.md"
        }
        panel.beginSheetModal(for: window) { result in
          guard result == .OK, let url = panel.url else {
            reply(nil, nil)
            return
          }
          if asCopy, let current, current.resolvingSymlinksInPath() == url.resolvingSymlinksInPath() {
            reply(nil, "不能覆盖原文件，选择其他文件名或位置保存副本。")
            return
          }
          self.queue.async { self.write(content, to: url, checkOriginal: false, reply: reply) }
        }
      }
    }
  }

  private func write(_ content: String, to url: URL, checkOriginal: Bool, reply: @escaping Reply) {
    do {
      if checkOriginal, try Data(contentsOf: url) != saved {
        DispatchQueue.main.async { reply(nil, "文件已在外部修改，未覆盖原文件，另存副本以保留当前修改。") }
        return
      }
      let data = Data(content.utf8)
      try data.write(to: url, options: .atomic)
      file = url
      saved = data
      DispatchQueue.main.async { reply(url.lastPathComponent, nil) }
    } catch {
      DispatchQueue.main.async { reply(nil, "无法保存文件，检查文件权限后重试，或另存副本。") }
    }
  }
}
