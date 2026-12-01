import { requireNativeModule } from 'expo';
import * as FileSystem from 'expo-file-system';
import { PermissionsAndroid, Platform } from 'react-native';
import { TrackerPhoto } from '../types';
import type { PageRequest, NativePage } from './trackerCapture';
import { weekKey } from './week';

const folder = () => {
  if (!FileSystem.documentDirectory) throw new Error('Photo storage is unavailable.');
  return FileSystem.documentDirectory + 'tracker-pages/';
};

export function trackerPhotoUri(id: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Invalid tracker photo.');
  }
  return folder() + id + '.jpg';
}

interface CaptureModule {
  captureAsync(json: string): Promise<void>;
  resumeAsync(id: string): Promise<void>;
  getPendingAsync(): Promise<string | null>;
  clearAsync(id: string): Promise<void>;
}

const scanner = () => requireNativeModule<CaptureModule>('TrackerDocumentScanner');
export const startNativeCapture = (request: PageRequest) => scanner().captureAsync(JSON.stringify(request));
export const reopenNativeCapture = (id: string) => scanner().resumeAsync(id);
export const clearNativeCapture = (id: string) => scanner().clearAsync(id);

export async function pendingNativeCapture(): Promise<NativePage | null> {
  const json = await scanner().getPendingAsync();
  return json ? JSON.parse(json) : null;
}

export async function readTrackerPhoto(id: string) {
  const uri = trackerPhotoUri(id);
  if (!(await FileSystem.getInfoAsync(uri)).exists) throw new Error('Choose the photo from your phone album to attach it again.');
  return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
}

export async function discardPrivatePhoto(id: string) {
  await FileSystem.deleteAsync(trackerPhotoUri(id), { idempotent: true });
}

export async function copyToTrackerAlbum(photo: TrackerPhoto) {
  if (Platform.OS === 'android' && Number(Platform.Version) <= 28) {
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE);
    if (result !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('Allow storage access to save a copy to Pictures.');
  }
  const date = new Date(photo.date + 'T12:00:00');
  const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][date.getDay()];
  const album = requireNativeModule<{ saveAsync: (id: string, date: string, week: string, day: string, time: number) => Promise<void> }>('TrackerAlbum');
  await album.saveAsync(photo.id, photo.date, weekKey(date).slice(-3), day, date.getTime());
}
