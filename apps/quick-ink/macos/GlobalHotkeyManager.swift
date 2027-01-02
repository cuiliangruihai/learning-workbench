import Carbon
import Foundation

final class GlobalHotkeyManager {
  private var hotKeyRef: EventHotKeyRef?
  private var eventHandlerRef: EventHandlerRef?
  private let hotKeyID = EventHotKeyID(signature: OSType(0x5149_4E4B), id: 1) // 'QINK'
  private var onTrigger: () -> Void
  private var activeKeyCode: UInt32?
  private var activeModifiers: UInt32?
  private(set) var isSuspended = false

  init(onTrigger: @escaping () -> Void) {
    self.onTrigger = onTrigger
    installHandler()
  }

  deinit {
    unregister()
    if let handler = eventHandlerRef {
      RemoveEventHandler(handler)
    }
  }

  private func installHandler() {
    var eventSpec = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard),
      eventKind: UInt32(kEventHotKeyPressed)
    )
    let selfPtr = Unmanaged.passUnretained(self).toOpaque()
    InstallEventHandler(
      GetApplicationEventTarget(),
      { _, _, userData in
        guard let userData else { return noErr }
        let manager = Unmanaged<GlobalHotkeyManager>.fromOpaque(userData).takeUnretainedValue()
        DispatchQueue.main.async {
          manager.onTrigger()
        }
        return noErr
      },
      1,
      &eventSpec,
      selfPtr,
      &eventHandlerRef
    )
  }

  @discardableResult
  func register(keyCode: UInt32, modifiers: UInt32) -> Bool {
    unregister()
    var ref: EventHotKeyRef?
    let status = RegisterEventHotKey(
      keyCode,
      modifiers,
      hotKeyID,
      GetApplicationEventTarget(),
      0,
      &ref
    )
    if status == noErr, let ref {
      self.hotKeyRef = ref
      self.activeKeyCode = keyCode
      self.activeModifiers = modifiers
      self.isSuspended = false
      return true
    }
    return false
  }

  func suspend() {
    guard !isSuspended else { return }
    isSuspended = true
    if let ref = hotKeyRef {
      UnregisterEventHotKey(ref)
      hotKeyRef = nil
    }
  }

  @discardableResult
  func resume() -> Bool {
    isSuspended = false
    if hotKeyRef != nil { return true }
    guard let keyCode = activeKeyCode, let modifiers = activeModifiers else { return false }
    var ref: EventHotKeyRef?
    let status = RegisterEventHotKey(
      keyCode,
      modifiers,
      hotKeyID,
      GetApplicationEventTarget(),
      0,
      &ref
    )
    if status == noErr, let ref {
      self.hotKeyRef = ref
      return true
    }
    return false
  }

  func unregister() {
    if let ref = hotKeyRef {
      UnregisterEventHotKey(ref)
      hotKeyRef = nil
    }
    activeKeyCode = nil
    activeModifiers = nil
    isSuspended = false
  }
}
