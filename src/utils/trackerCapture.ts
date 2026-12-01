import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { useTrackerStore } from '../store/trackerStore';
import { parseBodyweightImage, parseTrackerImage } from './claudeClient';
import { localDate, weekKey } from './week';
import { TrackerEntry, TrackerPhoto, WorkoutSession } from '../types';
import { clearNativeCapture, copyToTrackerAlbum, discardPrivatePhoto, pendingNativeCapture, readTrackerPhoto, reopenNativeCapture, startNativeCapture } from './trackerPhotos';

export type CaptureResult =
  | { status: 'saved'; entry: TrackerEntry; notices: string[] }
  | { status: 'scan-unavailable' }
  | { status: 'pending-save'; id: string; message: string }
  | { status: 'cancelled' }
  | { status: 'no-permission' }
  | { status: 'error'; message: string };

export type BodyweightCaptureResult =
  | { status: 'saved'; kg: number }
  | { status: 'cancelled' }
  | { status: 'no-key' }
  | { status: 'no-permission' }
  | { status: 'empty' }
  | { status: 'error'; message: string };

export type CaptureSource = 'camera' | 'library';
export type TrackerCaptureSource = CaptureSource | 'scan';

/** Open the camera or photo library and return a base64 JPEG, or a failure status. */
async function grabImage(
  source: CaptureSource, quality = 0.5,
): Promise<{ ok: true; base64: string } | { ok: false; status: 'cancelled' | 'no-permission' }> {
  let shot: ImagePicker.ImagePickerResult;
  if (source === 'library') {
    // Existing photo (e.g. taken earlier). The Android photo picker needs no
    // runtime permission.
    shot = await ImagePicker.launchImageLibraryAsync({
      base64: true,
      quality,
      allowsEditing: true,
      mediaTypes: ['images'],
    });
  } else {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return { ok: false, status: 'no-permission' };
    shot = await ImagePicker.launchCameraAsync({
      base64: true,
      quality,
      allowsEditing: true,
    });
  }
  if (shot.canceled || !shot.assets?.[0]?.base64) return { ok: false, status: 'cancelled' };
  return { ok: true, base64: shot.assets[0].base64 };
}

type Session = Pick<WorkoutSession, 'id' | 'date' | 'day'>;

export type CaptureOrigin = 'complete' | 'history' | 'tracker';
export interface PageRequest {
  photoId: string;
  entryId: string;
  replacing: boolean;
  oldPhotoId?: string;
  capturedAt: string;
  workoutDate: string;
  weekKey: string;
  source: TrackerCaptureSource;
  origin: CaptureOrigin;
  session?: Session;
  column?: number;
}
export interface NativePage {
  request: PageRequest;
  status: 'waiting' | 'save-failed' | 'approved' | 'cancelled' | 'no-permission' | 'scan-unavailable' | 'error';
  message?: string;
}

export function sessionFields(session: Session) {
  const date = new Date(session.date);
  return { sessionId: session.id, workoutDate: localDate(date), weekKey: weekKey(date) };
}

export function linkTrackerEntry(id: string, session: Session) {
  return useTrackerStore.getState().updateEntry(id, current => {
    if (current.sessionId && current.sessionId !== session.id) throw new Error('That page is already linked to another workout.');
    return sessionFields(session);
  });
}

function updatePhoto(entry: TrackerEntry, change: Partial<TrackerPhoto>, fields: Partial<TrackerEntry> = {}) {
  return useTrackerStore.getState().updateEntry(entry.id, current => {
    if (!current.photo || current.photo.id !== entry.photo?.id) throw new Error('The tracker photo has changed. Open the current photo.');
    return { ...fields, photo: { ...current.photo, ...change } };
  });
}

export async function savePhoneCopy(entry: TrackerEntry) {
  if (!entry.photo) throw new Error('Attach a photo first.');
  await copyToTrackerAlbum(entry.photo);
  await updatePhoto(entry, { inAlbum: true });
}

export async function readPageEntries(entry: TrackerEntry, column = entry.photo?.column, jpeg?: string) {
  const key = useTrackerStore.getState().apiKey;
  if (!key) throw new Error('Add your API key in Settings when you want to read the handwriting.');
  if (!entry.photo) throw new Error('Attach a photo first.');
  const historical = Boolean(entry.sessionId && entry.weekKey !== weekKey());
  const parsed = await parseTrackerImage(jpeg ?? await readTrackerPhoto(entry.photo.id), key, {
    date: entry.workoutDate, historical, column,
  });
  if (!parsed.exercises.some(ex => ex.sets.length) || (column && parsed.weekNumber !== column)) {
    throw new Error('No sets could be read for this workout. Choose the printed week and try again, or attach a clearer photo.');
  }
  const title = [parsed.month, parsed.day].filter(Boolean).join(' · ');
  await updatePhoto(entry, { needsReading: false, column }, {
    month: parsed.month ?? undefined, day: parsed.day ?? entry.day,
    title: title || entry.title, weekNumber: parsed.weekNumber, weekDate: parsed.weekDate ?? undefined,
    exercises: parsed.exercises, notes: parsed.notes ?? undefined, rawText: parsed.rawText,
  });
}

const message = (error: unknown) => error instanceof Error ? error.message : 'Please try again.';

// The native journal and its reviewed JPEG survive both Activity and process recreation.
let processing = false;

async function finishCapture(page: NativePage): Promise<CaptureResult> {
  const { request, status } = page;
  const { photoId, session, column } = request;
  if (status === 'waiting') throw new Error('The tracker page is still open.');
  if (status === 'save-failed') return { status: 'pending-save', id: photoId, message: page.message || 'The reviewed page is waiting to be saved.' };
  if (status !== 'approved') {
    await clearNativeCapture(photoId);
    return status === 'error'
      ? { status, message: page.message || 'Please take or choose the photo again.' } : { status };
  }

  const store = useTrackerStore.getState();
  let entry = store.entries.find(e => e.id === request.entryId);
  if (entry?.photo?.id !== photoId) {
    const photo: TrackerPhoto = {
      id: photoId, date: request.workoutDate, inAlbum: false, needsReading: !entry?.exercises.length, column,
    };
    if (request.replacing) {
      await store.updateEntry(request.entryId, current => {
        if (current.photo?.id !== request.oldPhotoId || current.sessionId !== session?.id) {
          throw new Error('Another page was attached to this workout while the camera was open.');
        }
        return { photo: { ...photo, needsReading: !current.exercises.length } };
      });
    } else {
      if (entry) throw new Error('Another photo is already saved on this page.');
      await store.addEntry({
        id: request.entryId, capturedAt: request.capturedAt, exercises: [], day: session?.day,
        title: session ? session.day[0].toUpperCase() + session.day.slice(1) + ' · ' + request.workoutDate : 'Workout page',
        sessionId: session?.id, workoutDate: request.workoutDate, weekKey: request.weekKey, photo,
      });
    }
  }
  entry = useTrackerStore.getState().entries.find(e => e.id === request.entryId);
  if (entry?.photo?.id !== photoId) throw new Error('The tracker page changed while saving.');
  if (request.oldPhotoId) await discardPrivatePhoto(request.oldPhotoId).catch(() => {});
  const notices: string[] = [];
  if (!entry.photo.inAlbum) {
    try { await savePhoneCopy(entry); }
    catch (error) { notices.push('Gallery copy pending. ' + message(error)); }
  }
  if (entry.photo.needsReading) {
    try { await readPageEntries(entry, column); }
    catch (error) { notices.push(message(error)); }
  }
  await clearNativeCapture(photoId);
  return { status: 'saved', entry: useTrackerStore.getState().entries.find(e => e.id === request.entryId) ?? entry, notices };
}

async function readResult(id: string): Promise<CaptureResult> {
  try {
    const page = await pendingNativeCapture();
    if (!page || page.request.photoId !== id) throw new Error('The capture request could not be found.');
    return await finishCapture(page);
  } catch (error) {
    return { status: 'pending-save', id, message: message(error) };
  }
}

export async function runTrackerCapture(
  source: TrackerCaptureSource = 'scan', session?: Session, column?: number,
  origin: CaptureOrigin = session ? 'history' : 'tracker',
): Promise<CaptureResult> {
  if (processing) return { status: 'cancelled' };
  processing = true;
  try {
    const pending = await pendingNativeCapture();
    if (pending) return { status: 'pending-save', id: pending.request.photoId, message: 'Finish saving your previous capture first.' };
    const previous = session && useTrackerStore.getState().entries.find(e => e.sessionId === session.id);
    const now = new Date();
    const date = session ? new Date(session.date) : now;
    const request: PageRequest = {
      photoId: Crypto.randomUUID(), entryId: previous?.id ?? Crypto.randomUUID(), replacing: !!previous,
      oldPhotoId: previous?.photo?.id, capturedAt: now.toISOString(), workoutDate: localDate(date), weekKey: weekKey(date),
      origin, source, column, session: session && { id: session.id, day: session.day, date: session.date },
    };
    await startNativeCapture(request);
    return await readResult(request.photoId);
  } catch (error) {
    return { status: 'error', message: message(error) };
  } finally { processing = false; }
}

export async function recoverTrackerCapture(onResume: (request: PageRequest) => void) {
  if (processing) return null;
  const page = await pendingNativeCapture();
  if (!page || processing) return null;
  processing = true;
  try {
    onResume(page.request);
    if (page.status === 'waiting' || page.status === 'save-failed') await reopenNativeCapture(page.request.photoId);
    return { request: page.request, result: await readResult(page.request.photoId) };
  } finally { processing = false; }
}

export async function discardTrackerCapture(id: string) {
  const pending = await pendingNativeCapture();
  if (!pending || pending.request.photoId !== id || processing) return;
  if (!useTrackerStore.getState().entries.some(e => e.photo?.id === id)) await discardPrivatePhoto(id);
  await clearNativeCapture(id);
}

/**
 * Photo → Claude → bodyweight entry: reads a scale photo (camera or library)
 * and logs the weight for this week so it flows into the weekly CSV alongside
 * the manually-typed weigh-ins.
 */
export async function runBodyweightCapture(
  source: CaptureSource = 'camera',
): Promise<BodyweightCaptureResult> {
  const { apiKey, addBodyweight } = useTrackerStore.getState();
  if (!apiKey) return { status: 'no-key' };

  const img = await grabImage(source);
  if (!img.ok) return { status: img.status };

  try {
    const parsed = await parseBodyweightImage(img.base64, apiKey);
    if (parsed.kg == null) return { status: 'empty' };
    await addBodyweight(parsed.kg);
    return { status: 'saved', kg: parsed.kg };
  } catch (e: any) {
    return { status: 'error', message: e?.message ?? 'Failed to read the weight.' };
  }
}
