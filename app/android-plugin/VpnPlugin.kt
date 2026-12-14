package com.example.myvpn

import android.app.Activity
import android.content.Intent
import android.net.VpnService
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import kotlin.concurrent.thread

@CapacitorPlugin(name = "VpnPlugin")
class VpnPlugin : Plugin() {
    private val backend by lazy { GoBackend(context.applicationContext) }
    private val tunnel = object : Tunnel {
        override fun getName() = "myvpn"
        override fun onStateChange(newState: Tunnel.State) {}
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        val cfg = call.getString("config")
        if (cfg.isNullOrBlank()) {
            call.reject("No WireGuard config provided")
            return
        }
        val prepare = VpnService.prepare(context)
        if (prepare != null) {
            startActivityForResult(call, prepare, "onVpnPermissionResult")
        } else {
            startTunnel(cfg, call)
        }
    }

    @ActivityCallback
    private fun onVpnPermissionResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val cfg = call.getString("config")
        if (result.resultCode == Activity.RESULT_OK && !cfg.isNullOrBlank()) {
            startTunnel(cfg, call)
        } else {
            call.reject("VPN permission denied")
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        thread {
            try {
                backend.setState(tunnel, Tunnel.State.DOWN, null)
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: e.toString())
            }
        }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        val state = backend.getState(tunnel).name
        call.resolve(JSObject().put("status", state))
    }

    @PluginMethod
    fun stats(call: PluginCall) {
        try {
            val s = backend.getStatistics(tunnel)
            call.resolve(JSObject().put("rx", s.totalRx()).put("tx", s.totalTx()))
        } catch (_: Exception) {
            call.resolve(JSObject().put("rx", 0L).put("tx", 0L))
        }
    }

    private fun startTunnel(cfg: String, call: PluginCall) {
        thread {
            try {
                val config = Config.parse(cfg.byteInputStream())
                backend.setState(tunnel, Tunnel.State.UP, config)
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: e.toString())
            }
        }
    }
}
