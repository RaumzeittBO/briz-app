import { auth, firebaseConfig, isFirebaseEmulatorEnabled } from './firebase';
import { compressImage } from './catalogImageUpload';
import { validateCatalogImage } from './imageUpload';

export async function uploadRentalCustodyDocument(rentalId: string, source: File): Promise<string> {
  const error = validateCatalogImage(source);
  if (error) throw new Error(error);
  const image = await compressImage(source, 1200, 1200, 0.78);
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error('Inicia sesión nuevamente para cargar el documento.');
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await image.arrayBuffer())), byte => byte.toString(16).padStart(2, '0')).join('');
  const host = import.meta.env.VITE_FIREBASE_EMULATOR_HOST || '127.0.0.1';
  const configuredPort = Number(import.meta.env.VITE_FIREBASE_EMULATOR_FUNCTIONS_PORT);
  const port = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535 ? configuredPort : 5001;
  const endpoint = isFirebaseEmulatorEnabled ? `http://${host}:${port}/${firebaseConfig.projectId}/us-central1/uploadRentalCustodyDocument`
    : `https://us-central1-${firebaseConfig.projectId}.cloudfunctions.net/uploadRentalCustodyDocument`;
  const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg', 'X-Rental-Id': rentalId, 'X-File-Sha256': hash }, body: image });
  const result = await response.json().catch(() => ({})) as { error?: string; documentId?: string };
  if (!response.ok || !result.documentId) throw new Error(result.error || 'No se pudo guardar el documento.');
  return result.documentId;
}
