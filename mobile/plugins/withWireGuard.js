const {
  withAppBuildGradle,
  withProjectBuildGradle,
  withMainApplication,
  withAndroidManifest,
  withDangerousMod,
} = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

module.exports = function withWireGuard(config) {
  // 1. Ensure minSdkVersion >= 24 in root build.gradle
  config = withProjectBuildGradle(config, (cfg) => {
    cfg.modResults.contents = cfg.modResults.contents.replace(
      /minSdkVersion\s*=\s*Integer\.parseInt\(findProperty\('android\.minSdkVersion'\)\s*\?:\s*'\d+'\)/,
      'minSdkVersion = 24'
    );
    cfg.modResults.contents = cfg.modResults.contents.replace(
      /minSdkVersion\s*=\s*\d+/,
      'minSdkVersion = 24'
    );
    return cfg;
  });

  // 2. Add WireGuard + OpenVPN dependencies
  config = withAppBuildGradle(config, (cfg) => {
    const wgDep = 'implementation("com.wireguard.android:tunnel:1.0.20230706")';
    const ovpnDep = 'implementation("io.github.tim06:openvpn:1.1.3")';
    if (!cfg.modResults.contents.includes('com.wireguard.android:tunnel')) {
      cfg.modResults.contents = cfg.modResults.contents.replace(
        /dependencies\s*\{/,
        `dependencies {\n    ${wgDep}\n    ${ovpnDep}`
      );
    }
    return cfg;
  });

  // 3. Register VpnPackage in MainApplication.kt
  config = withMainApplication(config, (cfg) => {
    let contents = cfg.modResults.contents;
    if (!contents.includes('VpnPackage()')) {
      if (contents.includes('val packages = PackageList(this).packages')) {
        contents = contents.replace(
          'val packages = PackageList(this).packages',
          'val packages = PackageList(this).packages\n            packages.add(VpnPackage())'
        );
      } else {
        contents = contents.replace(
          /PackageList\(this\)\.packages\.apply\s*\{/,
          'PackageList(this).packages.apply {\n              add(VpnPackage())'
        );
      }
      cfg.modResults.contents = contents;
    }
    return cfg;
  });

  // 4. Add FileProvider, <queries>, VpnKeepAliveService, and single-process merge for OpenVPNService
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest.$ = manifest.$ || {};
    manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';

    manifest.queries = manifest.queries || [];
    manifest.queries.push({
      intent: [
        {
          action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
          category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
        },
      ],
    });

    const app = manifest.application?.[0];
    if (app) {
      app.provider = app.provider || [];
      const hasFp = app.provider.some(
        (p) => p.$?.['android:authorities'] === '${applicationId}.fileprovider'
      );
      if (!hasFp) {
        app.provider.push({
          $: {
            'android:name': 'androidx.core.content.FileProvider',
            'android:authorities': '${applicationId}.fileprovider',
            'android:exported': 'false',
            'android:grantUriPermissions': 'true',
          },
          'meta-data': [
            {
              $: {
                'android:name': 'android.support.FILE_PROVIDER_PATHS',
                'android:resource': '@xml/file_paths',
              },
            },
          ],
        });
      }

      app.service = app.service || [];
      const upsertService = (entry) => {
        const name = entry.$['android:name'];
        const idx = app.service.findIndex((s) => s.$?.['android:name'] === name);
        if (idx >= 0) {
          app.service[idx] = entry;
        } else {
          app.service.push(entry);
        }
      };

      upsertService({
        $: {
          'android:name': 'com.example.myvpn.VpnKeepAliveService',
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:stopWithTask': 'false',
          'android:foregroundServiceType': 'specialUse',
        },
        property: [
          {
            $: {
              'android:name': 'android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE',
              'android:value': 'vpn_tunnel_keepalive',
            },
          },
        ],
      });

      upsertService({
        $: {
          'android:name': 'com.example.myvpn.MyOpenVpnService',
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:permission': 'android.permission.BIND_VPN_SERVICE',
          'android:stopWithTask': 'false',
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.net.VpnService' } }],
          },
        ],
      });

      upsertService({
        $: {
          'android:name': 'com.example.myvpn.MovieBoxShieldService',
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:permission': 'android.permission.BIND_VPN_SERVICE',
          'android:stopWithTask': 'false',
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.net.VpnService' } }],
          },
        ],
      });

      // Run legacy OpenVPNService in main process (no child <property> tags!)
      upsertService({
        $: {
          'android:name': 'com.tim.openvpn.service.OpenVPNService',
          'android:exported': 'true',
          'android:process': 'com.example.myvpn',
          'android:stopWithTask': 'false',
          'tools:replace': 'android:process',
        },
      });
    }
    return cfg;
  });

  // 5. Copy VpnModule.java, VpnPackage.java, VpnKeepAliveService.java, MyOpenVpnService.java, MovieBoxShieldService.java, and write res/xml/file_paths.xml
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const root = cfg.modRequest.projectRoot;
      const javaDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app/src/main/java/com/example/myvpn'
      );
      fs.mkdirSync(javaDir, { recursive: true });
      fs.copyFileSync(
        path.join(root, 'android-native/VpnModule.java'),
        path.join(javaDir, 'VpnModule.java')
      );
      fs.copyFileSync(
        path.join(root, 'android-native/VpnPackage.java'),
        path.join(javaDir, 'VpnPackage.java')
      );
      fs.copyFileSync(
        path.join(root, 'android-native/VpnKeepAliveService.java'),
        path.join(javaDir, 'VpnKeepAliveService.java')
      );
      fs.copyFileSync(
        path.join(root, 'android-native/MyOpenVpnService.java'),
        path.join(javaDir, 'MyOpenVpnService.java')
      );
      fs.copyFileSync(
        path.join(root, 'android-native/MovieBoxShieldService.java'),
        path.join(javaDir, 'MovieBoxShieldService.java')
      );

      const xmlDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app/src/main/res/xml'
      );
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(
        path.join(xmlDir, 'file_paths.xml'),
        `<?xml version="1.0" encoding="utf-8"?>\n<paths>\n    <cache-path name="apk_cache" path="." />\n</paths>\n`,
        'utf8'
      );
      return cfg;
    },
  ]);

  return config;
};
