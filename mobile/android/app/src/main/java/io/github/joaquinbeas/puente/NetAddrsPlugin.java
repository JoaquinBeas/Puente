package io.github.joaquinbeas.puente;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;

/**
 * Devuelve las IP del móvil (wifi, datos, VPN). La WebView las esconde en los
 * candidatos de WebRTC tras un nombre ".local" que el ordenador no puede
 * resolver; con ellas el ordenador puede llamar directamente al móvil.
 */
@CapacitorPlugin(name = "NetAddrs")
public class NetAddrsPlugin extends Plugin {

    @PluginMethod
    public void list(PluginCall call) {
        JSArray out = new JSArray();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (a.isLoopbackAddress() || a.isLinkLocalAddress() || a.isAnyLocalAddress()) continue;
                    String s = a.getHostAddress();
                    if (s == null) continue;
                    int pct = s.indexOf('%');
                    if (pct >= 0) s = s.substring(0, pct);
                    out.put(s);
                }
            }
        } catch (Exception ignored) {
            // Sin interfaces legibles: se sigue sin ellas.
        }
        JSObject res = new JSObject();
        res.put("addresses", out);
        call.resolve(res);
    }
}
