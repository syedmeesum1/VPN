package com.example.myvpn;

import android.app.Activity;
import android.content.Intent;
import android.net.VpnService;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.wireguard.android.backend.GoBackend;
import com.wireguard.android.backend.Statistics;
import com.wireguard.android.backend.Tunnel;
import com.wireguard.config.Config;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "VpnPlugin")
public class VpnPlugin extends Plugin {
    private GoBackend backend;
    private final Tunnel tunnel = new Tunnel() {
        @Override
        public String getName() {
            return "myvpn";
        }

        @Override
        public void onStateChange(State newState) {}
    };

    private synchronized GoBackend getBackend() {
        if (backend == null) {
            backend = new GoBackend(getContext().getApplicationContext());
        }
        return backend;
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String cfg = call.getString("config");
        if (cfg == null || cfg.trim().isEmpty()) {
            call.reject("No WireGuard config provided");
            return;
        }
        Intent prepare = VpnService.prepare(getContext());
        if (prepare != null) {
            startActivityForResult(call, prepare, "onVpnPermissionResult");
        } else {
            startTunnel(cfg, call);
        }
    }

    @ActivityCallback
    private void onVpnPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String cfg = call.getString("config");
        if (result.getResultCode() == Activity.RESULT_OK && cfg != null && !cfg.trim().isEmpty()) {
            startTunnel(cfg, call);
        } else {
            call.reject("VPN permission denied");
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        new Thread(() -> {
            try {
                getBackend().setState(tunnel, Tunnel.State.DOWN, null);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @PluginMethod
    public void status(PluginCall call) {
        String state = getBackend().getState(tunnel).name();
        call.resolve(new JSObject().put("status", state));
    }

    @PluginMethod
    public void stats(PluginCall call) {
        try {
            Statistics s = getBackend().getStatistics(tunnel);
            call.resolve(new JSObject().put("rx", s.totalRx()).put("tx", s.totalTx()));
        } catch (Exception e) {
            call.resolve(new JSObject().put("rx", 0L).put("tx", 0L));
        }
    }

    private void startTunnel(String cfg, PluginCall call) {
        new Thread(() -> {
            try {
                Config config = Config.parse(new ByteArrayInputStream(cfg.getBytes(StandardCharsets.UTF_8)));
                getBackend().setState(tunnel, Tunnel.State.UP, config);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }
}
