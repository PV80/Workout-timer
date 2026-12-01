import { router } from 'expo-router';
import { Alert } from 'react-native';
import type { BodyweightCaptureResult, CaptureResult, CaptureSource, PageRequest } from './trackerCapture';

import { discardTrackerCapture, recoverTrackerCapture, runTrackerCapture } from './trackerCapture';
import { TrackerEntry } from '../types';
import { weekKey } from './week';

export function openSavedTrackerPage(entry: TrackerEntry, friday = false) {
  if (entry.sessionId && entry.weekKey !== weekKey()) {
    router.replace({ pathname: '/history', params: { sessionId: entry.sessionId } });
  } else {
    router.replace({ pathname: '/tracker', params: { entryId: entry.id, ...(friday ? { review: 'week' } : {}) } });
  }
}

function openCaptureOrigin(request: PageRequest) {
  if (request.session && request.origin !== 'tracker') {
    router.replace({ pathname: request.origin === 'complete' ? '/complete' : '/history', params: { sessionId: request.session.id } });
  } else {
    router.replace('/tracker');
  }
}

export async function resumeTrackerPage() {
  try {
    const recovered = await recoverTrackerCapture(openCaptureOrigin);
    if (!recovered) return;
    const { request } = recovered;
    function show(result: CaptureResult) {
      if (handleCaptureResult(result, async source => {
        show(await runTrackerCapture(source, request.session, request.column, request.origin));
      }) && result.status === 'saved' && request.origin !== 'history') {
        openSavedTrackerPage(result.entry, request.origin === 'complete' && request.session?.day === 'friday');
      }
    }
    show(recovered.result);
  } catch (error) {
    Alert.alert('Tracker capture could not resume', error instanceof Error ? error.message : 'Please reopen the app.', [
      { text: 'Close' }, { text: 'Retry', onPress: resumeTrackerPage },
    ]);
  }
}

/** Ask whether to use the camera or an existing photo, then run the chosen flow. */
export function promptCaptureSource(
  run: (source: CaptureSource) => void,
  copy?: { title: string; message: string; cameraLabel?: string },
) {
  Alert.alert(
    copy?.title ?? 'Log tracker page',
    copy?.message ?? 'Photograph the page now, or pick a photo you already took.',
    [
      { text: copy?.cameraLabel ?? 'Take photo', onPress: () => run('camera') },
      { text: 'Choose from library', onPress: () => run('library') },
      { text: 'Cancel', style: 'cancel' },
    ],
  );
}

/** Map a bodyweight capture result to an alert. Returns true if a weight was saved. */
export function handleBodyweightResult(r: BodyweightCaptureResult): boolean {
  switch (r.status) {
    case 'saved':
      Alert.alert('Bodyweight logged', `${r.kg} kg saved — it'll be in this week's CSV.`);
      return true;
    case 'no-key':
      Alert.alert('API key needed', 'Add your Anthropic API key in Settings → Tracker & API to read weigh-in photos.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: () => router.push('/settings') },
      ]);
      return false;
    case 'no-permission':
      Alert.alert('Camera permission', 'Camera access is needed to photograph your scale.');
      return false;
    case 'empty':
      Alert.alert('Couldn’t read the weight', 'No bodyweight was detected. Try a clear, straight-on photo of the scale display.');
      return false;
    case 'error':
      Alert.alert('Reading failed', r.message);
      return false;
    case 'cancelled':
    default:
      return false;
  }
}

export function handleCaptureResult(result: CaptureResult, retryWithPhoto: (source: CaptureSource) => void): boolean {
  switch (result.status) {
    case 'saved':
      Alert.alert('Tracker photo attached', result.notices.join('\n\n') || 'The reviewed page and its handwritten entries have been saved.');
      return true;
    case 'pending-save':
      Alert.alert('Tracker capture pending', result.message, [
        { text: 'Keep for later', style: 'cancel' },
        { text: 'Discard capture', style: 'destructive', onPress: () => discardTrackerCapture(result.id).catch(() => Alert.alert('Capture is still saved')) },
        { text: 'Retry', onPress: resumeTrackerPage },
      ]);
      return false;
    case 'scan-unavailable':
      promptCaptureSource(retryWithPhoto, {
        title: 'Document scanner unavailable',
        message: 'The scanner needs Google Play services and may need internet the first time. You can still photograph the page and crop it by hand.',
        cameraLabel: 'Use regular camera',
      });
      return false;
    case 'no-permission':
      Alert.alert('Camera permission', 'Allow camera access or choose a photo from your gallery.');
      return false;
    case 'error':
      Alert.alert('Photo could not be attached', result.message);
      return false;
    case 'cancelled':
      return false;
  }
}
