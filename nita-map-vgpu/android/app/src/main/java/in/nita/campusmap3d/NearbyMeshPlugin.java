package in.nita.campusmap3d;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.nearby.Nearby;
import com.google.android.gms.nearby.connection.AdvertisingOptions;
import com.google.android.gms.nearby.connection.ConnectionInfo;
import com.google.android.gms.nearby.connection.ConnectionLifecycleCallback;
import com.google.android.gms.nearby.connection.ConnectionResolution;
import com.google.android.gms.nearby.connection.ConnectionsClient;
import com.google.android.gms.nearby.connection.ConnectionsStatusCodes;
import com.google.android.gms.nearby.connection.DiscoveredEndpointInfo;
import com.google.android.gms.nearby.connection.DiscoveryOptions;
import com.google.android.gms.nearby.connection.EndpointDiscoveryCallback;
import com.google.android.gms.nearby.connection.Payload;
import com.google.android.gms.nearby.connection.PayloadCallback;
import com.google.android.gms.nearby.connection.PayloadTransferUpdate;
import com.google.android.gms.nearby.connection.Strategy;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

@CapacitorPlugin(
    name = "NearbyMesh",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        ),
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_ADVERTISE,
                Manifest.permission.BLUETOOTH_CONNECT
            }
        ),
        @Permission(
            alias = "nearbyWifi",
            strings = {
                Manifest.permission.NEARBY_WIFI_DEVICES
            }
        )
    }
)
public class NearbyMeshPlugin extends Plugin {
    private static final String TAG = "NearbyMeshPlugin";
    private static final String SERVICE_ID = "in.nita.campusmap3d";
    private static final Strategy MESH_STRATEGY = Strategy.P2P_CLUSTER;

    private ConnectionsClient connectionsClient;
    private final Set<String> connectedEndpoints = ConcurrentHashMap.newKeySet();
    private final Set<String> pendingEndpoints = ConcurrentHashMap.newKeySet();
    private final ConcurrentHashMap<String, String> endpointNames = new ConcurrentHashMap<>();

    private String localEndpointName = "NITA Student";
    private boolean isRunning = false;

    @Override
    public void load() {
        super.load();
        connectionsClient = Nearby.getConnectionsClient(getContext());
    }

    private List<String> getRequiredPermissionsForSdk() {
        List<String> perms = new ArrayList<>();
        perms.add(Manifest.permission.ACCESS_FINE_LOCATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            perms.add(Manifest.permission.BLUETOOTH_SCAN);
            perms.add(Manifest.permission.BLUETOOTH_ADVERTISE);
            perms.add(Manifest.permission.BLUETOOTH_CONNECT);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            perms.add(Manifest.permission.NEARBY_WIFI_DEVICES);
        }
        return perms;
    }

    private String[] getRequiredAliasesForSdk() {
        List<String> aliases = new ArrayList<>();
        aliases.add("location");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            aliases.add("bluetooth");
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            aliases.add("nearbyWifi");
        }
        return aliases.toArray(new String[0]);
    }

    private List<String> getMissingPermissions() {
        List<String> missing = new ArrayList<>();
        for (String perm : getRequiredPermissionsForSdk()) {
            if (ContextCompat.checkSelfPermission(getContext(), perm) != PackageManager.PERMISSION_GRANTED) {
                missing.add(perm);
            }
        }
        return missing;
    }

    private JSObject buildPermissionResult() {
        List<String> missing = getMissingPermissions();
        JSArray missingArr = new JSArray();
        for (String m : missing) {
            missingArr.put(m);
        }
        JSObject result = new JSObject();
        result.put("granted", missing.isEmpty());
        result.put("missing", missingArr);
        return result;
    }

    @Override
    @PluginMethod
    public void checkPermissions(PluginCall call) {
        call.resolve(buildPermissionResult());
    }

    @PluginMethod
    public void requestMeshPermissions(PluginCall call) {
        if (getMissingPermissions().isEmpty()) {
            call.resolve(buildPermissionResult());
            return;
        }
        requestPermissionForAliases(getRequiredAliasesForSdk(), call, "meshPermissionsCallback");
    }

    @PermissionCallback
    private void meshPermissionsCallback(PluginCall call) {
        call.resolve(buildPermissionResult());
    }

    @PluginMethod
    public void start(PluginCall call) {
        List<String> missing = getMissingPermissions();
        if (!missing.isEmpty()) {
            call.reject("Missing Nearby Connections permissions: " + missing);
            return;
        }

        String requestedName = call.getString("name", "NITA Student");
        localEndpointName = (requestedName != null && !requestedName.trim().isEmpty())
            ? requestedName.trim()
            : "NITA Student";

        if (connectionsClient == null) {
            connectionsClient = Nearby.getConnectionsClient(getContext());
        }

        if (isRunning) {
            JSObject res = new JSObject();
            res.put("started", true);
            res.put("serviceId", SERVICE_ID);
            call.resolve(res);
            return;
        }

        AdvertisingOptions advertisingOptions = new AdvertisingOptions.Builder()
            .setStrategy(MESH_STRATEGY)
            .build();

        DiscoveryOptions discoveryOptions = new DiscoveryOptions.Builder()
            .setStrategy(MESH_STRATEGY)
            .build();

        AtomicInteger remaining = new AtomicInteger(2);
        AtomicBoolean settled = new AtomicBoolean(false);

        Runnable markStepOk = () -> {
            if (remaining.decrementAndGet() == 0 && settled.compareAndSet(false, true)) {
                isRunning = true;
                emitStatus("started");
                JSObject res = new JSObject();
                res.put("started", true);
                res.put("serviceId", SERVICE_ID);
                call.resolve(res);
            }
        };

        try {
            connectionsClient
                .startAdvertising(localEndpointName, SERVICE_ID, connectionLifecycleCallback, advertisingOptions)
                .addOnSuccessListener(unused -> {
                    Log.i(TAG, "Started P2P_CLUSTER advertising on " + SERVICE_ID);
                    markStepOk.run();
                })
                .addOnFailureListener(err -> {
                    Log.e(TAG, "startAdvertising failed", err);
                    if (settled.compareAndSet(false, true)) {
                        stopInternal();
                        call.reject("Failed to start Nearby advertising: " + err.getMessage(), err);
                    }
                });

            connectionsClient
                .startDiscovery(SERVICE_ID, endpointDiscoveryCallback, discoveryOptions)
                .addOnSuccessListener(unused -> {
                    Log.i(TAG, "Started P2P_CLUSTER discovery on " + SERVICE_ID);
                    markStepOk.run();
                })
                .addOnFailureListener(err -> {
                    Log.e(TAG, "startDiscovery failed", err);
                    if (settled.compareAndSet(false, true)) {
                        stopInternal();
                        call.reject("Failed to start Nearby discovery: " + err.getMessage(), err);
                    }
                });
        } catch (SecurityException se) {
            Log.e(TAG, "Nearby permission revoked", se);
            stopInternal();
            if (settled.compareAndSet(false, true)) {
                call.reject("SecurityException starting Nearby mesh: " + se.getMessage(), se);
            }
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopInternal();
        emitStatus("stopped");
        call.resolve();
    }

    @PluginMethod
    public void broadcast(PluginCall call) {
        String payloadText = call.getString("payload");
        if (payloadText == null || payloadText.isEmpty()) {
            call.reject("Payload string is required");
            return;
        }
        if (connectionsClient == null || connectedEndpoints.isEmpty()) {
            JSObject res = new JSObject();
            res.put("sentTo", 0);
            call.resolve(res);
            return;
        }

        byte[] bytes = payloadText.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > ConnectionsClient.MAX_BYTES_DATA_SIZE) {
            call.reject("Payload exceeds Nearby Connections MAX_BYTES_DATA_SIZE");
            return;
        }

        List<String> targets = new ArrayList<>(connectedEndpoints);
        Payload payload = Payload.fromBytes(bytes);
        connectionsClient
            .sendPayload(targets, payload)
            .addOnSuccessListener(unused -> {
                JSObject res = new JSObject();
                res.put("sentTo", targets.size());
                call.resolve(res);
            })
            .addOnFailureListener(err -> {
                Log.w(TAG, "sendPayload failed", err);
                call.reject("Failed to broadcast mesh payload: " + err.getMessage(), err);
            });
    }

    private void stopInternal() {
        isRunning = false;
        if (connectionsClient != null) {
            try {
                connectionsClient.stopAdvertising();
                connectionsClient.stopDiscovery();
                connectionsClient.stopAllEndpoints();
            } catch (Exception e) {
                Log.w(TAG, "Error stopping Nearby client", e);
            }
        }
        connectedEndpoints.clear();
        pendingEndpoints.clear();
        endpointNames.clear();
    }

    private void emitStatus(String status) {
        JSObject data = new JSObject();
        data.put("status", status);
        data.put("peerCount", connectedEndpoints.size());
        notifyListeners("statusChanged", data);
    }

    private final EndpointDiscoveryCallback endpointDiscoveryCallback = new EndpointDiscoveryCallback() {
        @Override
        public void onEndpointFound(@NonNull String endpointId, @NonNull DiscoveredEndpointInfo info) {
            if (connectedEndpoints.contains(endpointId) || !pendingEndpoints.add(endpointId)) {
                return;
            }
            endpointNames.put(endpointId, info.getEndpointName());
            Log.i(TAG, "Found peer " + endpointId + " (" + info.getEndpointName() + ")");
            connectionsClient
                .requestConnection(localEndpointName, endpointId, connectionLifecycleCallback)
                .addOnFailureListener(err -> {
                    pendingEndpoints.remove(endpointId);
                    Log.w(TAG, "requestConnection failed for " + endpointId, err);
                });
        }

        @Override
        public void onEndpointLost(@NonNull String endpointId) {
            pendingEndpoints.remove(endpointId);
            Log.i(TAG, "Lost peer " + endpointId);
        }
    };

    private final ConnectionLifecycleCallback connectionLifecycleCallback = new ConnectionLifecycleCallback() {
        @Override
        public void onConnectionInitiated(@NonNull String endpointId, @NonNull ConnectionInfo connectionInfo) {
            endpointNames.put(endpointId, connectionInfo.getEndpointName());
            pendingEndpoints.add(endpointId);
            Log.i(TAG, "Accepting connection from " + endpointId + " (" + connectionInfo.getEndpointName() + ")");
            connectionsClient
                .acceptConnection(endpointId, payloadCallback)
                .addOnFailureListener(err -> {
                    pendingEndpoints.remove(endpointId);
                    Log.w(TAG, "acceptConnection failed for " + endpointId, err);
                });
        }

        @Override
        public void onConnectionResult(@NonNull String endpointId, @NonNull ConnectionResolution result) {
            pendingEndpoints.remove(endpointId);
            int statusCode = result.getStatus().getStatusCode();
            if (statusCode == ConnectionsStatusCodes.STATUS_OK) {
                connectedEndpoints.add(endpointId);
                String peerName = endpointNames.getOrDefault(endpointId, "NITA Peer");
                JSObject data = new JSObject();
                data.put("endpointId", endpointId);
                data.put("name", peerName);
                notifyListeners("peerConnected", data);
                emitStatus("connected");
                Log.i(TAG, "Connected to peer " + endpointId + " (total=" + connectedEndpoints.size() + ")");
            } else {
                endpointNames.remove(endpointId);
                Log.w(TAG, "Connection rejected/failed for " + endpointId + " status=" + statusCode);
            }
        }

        @Override
        public void onDisconnected(@NonNull String endpointId) {
            pendingEndpoints.remove(endpointId);
            connectedEndpoints.remove(endpointId);
            endpointNames.remove(endpointId);
            JSObject data = new JSObject();
            data.put("endpointId", endpointId);
            notifyListeners("peerDisconnected", data);
            emitStatus("disconnected");
            Log.i(TAG, "Disconnected from peer " + endpointId + " (total=" + connectedEndpoints.size() + ")");
        }
    };

    private final PayloadCallback payloadCallback = new PayloadCallback() {
        @Override
        public void onPayloadReceived(@NonNull String endpointId, @NonNull Payload payload) {
            if (payload.getType() != Payload.Type.BYTES) {
                return;
            }
            byte[] bytes = payload.asBytes();
            if (bytes == null || bytes.length == 0) {
                return;
            }
            String text = new String(bytes, StandardCharsets.UTF_8);
            JSObject data = new JSObject();
            data.put("endpointId", endpointId);
            data.put("payload", text);
            notifyListeners("payloadReceived", data);
        }

        @Override
        public void onPayloadTransferUpdate(@NonNull String endpointId, @NonNull PayloadTransferUpdate update) {
            // Bytes payloads arrive in a single callback via onPayloadReceived.
        }
    };

    @Override
    protected void handleOnDestroy() {
        stopInternal();
        super.handleOnDestroy();
    }
}
