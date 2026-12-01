import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { theme } from '../theme';
import type { TrackerCaptureSource } from '../utils/trackerCapture';

interface Props {
  visible: boolean;
  onClose: () => void;
  onChoose: (source: TrackerCaptureSource) => void;
}

export function TrackerSourcePicker({ visible, onClose, onChoose }: Props) {
  function choose(source: TrackerCaptureSource) {
    onClose();
    onChoose(source);
  }

  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <SafeAreaView style={styles.overlay}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={styles.sheet} accessibilityViewIsModal>
        <ScrollView bounces={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={styles.title}>Log tracker page</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Take photo and scan" onPress={() => choose('scan')} style={styles.scan}>
            <Text style={styles.scanLabel}>Take photo and scan</Text>
            <Text style={styles.scanDetail}>Detect the page edges, straighten and review.</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Use regular camera" onPress={() => choose('camera')} style={styles.option}>
            <Text style={styles.label}>Use regular camera</Text>
            <Text style={styles.scanDetail}>Crop the photo by hand.</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => choose('library')} style={styles.option}>
            <Text style={styles.label}>Choose from library</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.option}>
            <Text style={styles.cancel}>Cancel</Text>
          </Pressable>
        </ScrollView>
      </View>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.65)' },
  sheet: { maxHeight: '95%', margin: 12, borderRadius: 18, backgroundColor: theme.surface },
  content: { padding: 16, gap: 4 },
  title: { fontSize: 19, fontWeight: '700', color: theme.text, paddingBottom: 8 },
  scan: { minHeight: 60, padding: 12, justifyContent: 'center', borderWidth: 1, borderRadius: 10, borderColor: theme.green, backgroundColor: theme.raised },
  scanLabel: { color: theme.green, fontSize: 16, fontWeight: '700' },
  scanDetail: { color: theme.muted, fontSize: 13, marginTop: 2 },
  option: { paddingHorizontal: 12, minHeight: 48, justifyContent: 'center' },
  label: { color: theme.text, fontSize: 16 }, cancel: { color: theme.muted, fontSize: 15 },
});
