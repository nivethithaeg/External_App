import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Linking, Platform, StatusBar as RNStatusBar, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as Print from 'expo-print';
import WebViewImpl from 'react-native-webview';

// the package's bundled types lag behind React 19; treat it as a plain component
const WebView = WebViewImpl as unknown as React.ElementType;

// The live site. It must be https: an iPhone refuses plain http in an app, and no phone gives the camera to an http page.
// To try a local frontend, start Expo with EXPO_PUBLIC_SITE_URL=http://<laptop WiFi IP>:5173 (the camera will not work there).
const SITE_URL = process.env.EXPO_PUBLIC_SITE_URL || 'https://playnx.in';
const SITE_HOST = SITE_URL.replace(/^https?:\/\//, '').replace(/[/:].*$/, '');

// Links that belong in their own app or the browser, not inside PlaynX: phone, email, WhatsApp, UPI apps, maps and social media.
const OUTSIDE_HOSTS = /(^|\.)(wa\.me|whatsapp\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|youtube\.com|youtu\.be|linkedin\.com|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl|maps\.apple\.com)$/i;
function opensOutside(url: string, topFrame: boolean) {
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  const scheme = m?.[1].toLowerCase();
  if (!scheme || ['about', 'blob', 'data', 'javascript'].includes(scheme)) return false;
  if (scheme !== 'http' && scheme !== 'https') return true; // tel:, mailto:, upi:, whatsapp:, intent:…
  if (!topFrame) return false; // the payment page's own frames stay inside
  const host = url.replace(/^https?:\/\//i, '').replace(/[/:?#].*$/, '').toLowerCase();
  return host !== SITE_HOST && OUTSIDE_HOSTS.test(host);
}

export default function App() {
  return <SafeAreaProvider><Shell /></SafeAreaProvider>;
}

function Shell() {
  const insets = useSafeAreaInsets();
  // Phone status bar (time / WiFi / battery) height; on some Android builds the insets report 0, so fall back to the system value.
  const top = Math.max(insets.top, Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 0) : 0, 40);
  const bottom = insets.bottom;
  const web = useRef<{ goBack(): void; reload(): void } | null>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  // Android hardware back goes back inside the site first
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack) { web.current?.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack]);

  // The website hands generated files (CSV reports, documents) to the app: save into the app's folder, then open the share sheet
  // so the person can pick "Save to Files / Drive / WhatsApp / open with…". A receipt to print comes as HTML: the phone's
  // print screen, which can also save it as a PDF. (A WebView, above all on an iPhone, cannot download, open tabs or print.)
  const onMessage = useCallback(async (e: { nativeEvent: { data: string } }) => {
    let m: { type?: string; filename?: string; mime?: string; data?: string; html?: string };
    try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m.type === 'print' && m.html) {
      try { await Print.printAsync({ html: m.html }); } catch { Alert.alert('Print failed', 'Could not open the print screen. Please try again.'); }
      return;
    }
    try {
      if (m.type !== 'download' || !m.data) return;
      const name = (m.filename ?? 'download').replace(/[^\w.\- ]+/g, '_');
      const uri = (FileSystem.cacheDirectory ?? '') + name;
      await FileSystem.writeAsStringAsync(uri, m.data, { encoding: FileSystem.EncodingType.Base64 });
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: m.mime, dialogTitle: name });
      else Alert.alert('Saved', `${name} was saved on this phone.`);
    } catch { Alert.alert('Download failed', 'Could not save the file. Please try again.'); }
  }, []);

  // phone, email, WhatsApp, UPI and social links open in their own apps; everything else stays inside PlaynX
  const onShouldStart = useCallback((r: { url: string; isTopFrame?: boolean }) => {
    if (!opensOutside(r.url, r.isTopFrame !== false)) return true;
    Linking.openURL(r.url).catch(() => Alert.alert('Cannot open this link', 'No app on this phone can open it.'));
    return false;
  }, []);

  const retry = useCallback(() => { setFailed(false); setLoading(true); web.current?.reload(); }, []);

  return (
    <View style={[styles.root, { paddingTop: top, paddingBottom: bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <StatusBar style="light" />
      {failed ? (
        <View style={styles.center}>
          <Text style={styles.title}>Can’t reach PlaynX</Text>
          <Text style={styles.msg}>Check your internet connection and try again.{'\n'}{SITE_URL}</Text>
          <Pressable style={styles.btn} onPress={retry}><Text style={styles.btnText}>Try again</Text></Pressable>
        </View>
      ) : (
        <WebView
          ref={web}
          source={{ uri: SITE_URL }}
          style={styles.web}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={onShouldStart}
          originWhitelist={['*']}
          onNavigationStateChange={(s: { canGoBack: boolean }) => setCanGoBack(s.canGoBack)}
          onLoadEnd={() => setLoading(false)}
          onError={() => { setFailed(true); setLoading(false); }}
          onHttpError={(e: { nativeEvent: { statusCode: number } }) => { if (e.nativeEvent.statusCode >= 500) setFailed(true); }}
          pullToRefreshEnabled
          allowsBackForwardNavigationGestures
          geolocationEnabled
          javaScriptEnabled
          domStorageEnabled
          setSupportMultipleWindows={false}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          // iPhone: the live camera, venue video and selfie use the camera inside the page; the phone still asks the person once
          mediaCapturePermissionGrantType="grant"
        />
      )}
      {loading && !failed && <View style={styles.loader} pointerEvents="none"><ActivityIndicator size="large" color="#FF6500" /></View>}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b0b0b' },
  web: { flex: 1, backgroundColor: '#0b0b0b' },
  loader: { ...StyleSheet.absoluteFill as object, alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  title: { color: '#fff', fontSize: 20, fontWeight: '700', marginBottom: 8 },
  msg: { color: '#bbb', textAlign: 'center', marginBottom: 20, lineHeight: 20 },
  btn: { backgroundColor: '#FF6500', paddingHorizontal: 22, paddingVertical: 12, borderRadius: 10 },
  btnText: { color: '#000', fontWeight: '700' },
});
