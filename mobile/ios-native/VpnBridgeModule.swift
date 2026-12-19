import Foundation
import NetworkExtension
import React

@objc(VpnModule)
class VpnModule: NSObject {
  private var activeManager: NETunnelProviderManager?
  private var connectedAt: Date?

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc
  func prepare(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    NETunnelProviderManager.loadAllFromPreferences { managers, error in
      if let error = error {
        reject("IOS_VPN_PREPARE_ERR", error.localizedDescription, error)
        return
      }
      self.activeManager = managers?.first ?? NETunnelProviderManager()
      resolve(true)
    }
  }

  @objc
  func connect(
    _ configText: String,
    tunnelName: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    NETunnelProviderManager.loadAllFromPreferences { managers, error in
      if let error = error {
        reject("IOS_VPN_LOAD_ERR", error.localizedDescription, error)
        return
      }

      let manager = managers?.first ?? NETunnelProviderManager()
      let proto = NETunnelProviderProtocol()
      proto.providerBundleIdentifier = "com.example.myvpn.PacketTunnel"
      proto.serverAddress = tunnelName.isEmpty ? "MyVPN Global Relay" : tunnelName
      proto.providerConfiguration = [
        "config": configText,
        "mtu": 1280,
        "slowNetStabilizer": true
      ]

      manager.protocolConfiguration = proto
      manager.localizedDescription = "MyVPN Personal Shield"
      manager.isEnabled = true

      manager.saveToPreferences { saveErr in
        if let saveErr = saveErr {
          reject("IOS_VPN_ENTITLEMENT_REQUIRED", saveErr.localizedDescription, saveErr)
          return
        }
        manager.loadFromPreferences { _ in
          do {
            try manager.connection.startVPNTunnel()
            self.activeManager = manager
            self.connectedAt = Date()
            resolve("CONNECTED")
          } catch {
            reject("IOS_VPN_START_ERR", error.localizedDescription, error)
          }
        }
      }
    }
  }

  @objc
  func disconnect(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    activeManager?.connection.stopVPNTunnel()
    connectedAt = nil
    resolve(true)
  }

  @objc
  func getStatus(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let status = activeManager?.connection.status ?? .disconnected
    let isUp = (status == .connected)
    resolve([
      "connected": isUp,
      "state": isUp ? "UP" : "DOWN",
      "rxBytes": 0,
      "txBytes": 0
    ])
  }
}
