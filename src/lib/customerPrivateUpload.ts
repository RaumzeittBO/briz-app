import { auth, firebaseConfig, isFirebaseEmulatorEnabled } from '@/lib/firebase';
import { compressImage } from '@/lib/catalogImageUpload';
import { validateCatalogImage } from '@/lib/imageUpload';

export type ManualCustomerFileLabel = 'autofoto' | 'documento' | 'documentoReverso';

export async function uploadManualCustomerPrivateFile(customerId: string, label: ManualCustomerFileLabel, source: File): Promise<void> {
  const validationError = validateCatalogImage(source);
  if (validationError) throw new Error(validationError);
  const compressed = await compressImage(source, 1200, 1200, 0.78);
  if (compressed.size <= 0 || compressed.size > 10 * 1024 * 1024) throw new Error('La imagen comprimida debe pesar hasta 10 MB.');
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error('Inicia sesión nuevamente antes de guardar los documentos.');
  const fileHash = await crypto.subtle.digest('SHA-256', await compressed.arrayBuffer());
  const fileSha256 = Array.from(new Uint8Array(fileHash), byte => byte.toString(16).padStart(2, '0')).join('');
  const host = import.meta.env.VITE_FIREBASE_EMULATOR_HOST || '127.0.0.1';
  const portValue = Number(import.meta.env.VITE_FIREBASE_EMULATOR_FUNCTIONS_PORT);
  const port = Number.isInteger(portValue) && portValue > 0 && portValue <= 65535 ? portValue : 5001;
  const endpoint = isFirebaseEmulatorEnabled
    ? `http://${host}:${port}/${firebaseConfig.projectId}/us-central1/uploadManualCustomerPrivateFile`
    : `https://us-central1-${firebaseConfig.projectId}.cloudfunctions.net/uploadManualCustomerPrivateFile`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'image/jpeg',
      'X-Customer-Id': customerId,
      'X-File-Label': label,
      'X-File-Sha256': fileSha256,
    },
    body: compressed,
  });
  const result = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(result.error || 'No se pudo guardar el documento privado.');
}
