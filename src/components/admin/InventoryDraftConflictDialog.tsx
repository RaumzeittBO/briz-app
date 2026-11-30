import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { WheelSizeDraftConflict } from '@/lib/inventoryDraft';

type Props = {
  open: boolean;
  itemName: string;
  conflicts: WheelSizeDraftConflict[];
  busy?: boolean;
  error?: string;
  onOpenChange: (open: boolean) => void;
  onUseServerValues: () => void;
  onApplyManualDelta: (conflict: WheelSizeDraftConflict) => void;
};

function valueLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function fieldLabel(conflict: WheelSizeDraftConflict): string {
  if (conflict.field === 'stock') return `Stock del aro ${conflict.wheelSize}`;
  if (conflict.field === 'remove') return `Eliminar aro ${conflict.wheelSize}`;
  if (conflict.field === 'add') return `Agregar aro ${conflict.wheelSize}`;
  if (conflict.field === 'rename') return `Cambiar aro ${conflict.wheelSize}`;
  return conflict.wheelSize ? `${conflict.field} · aro ${conflict.wheelSize}` : conflict.field;
}

export function InventoryDraftConflictDialog({ open, itemName, conflicts, busy = false, error = '', onOpenChange, onUseServerValues, onApplyManualDelta }: Props) {
  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!busy) onOpenChange(nextOpen); }}>
      <DialogContent className="max-h-[88dvh] max-w-xl overflow-y-auto border-slate-300 bg-white text-slate-900 shadow-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-black text-slate-950">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
            El stock cambió mientras editabas este producto.
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-700">
            {itemName}. Revisa cada diferencia antes de continuar. Las operaciones de alquiler y mantenimiento permanecen registradas.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {conflicts.map((conflict, index) => (
            <section key={`${conflict.field}:${conflict.wheelSize}:${index}`} className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
              <h3 className="font-black text-slate-950">{fieldLabel(conflict)}</h3>
              <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-slate-800">
                <dt>Cantidad al abrir el editor</dt><dd className="font-mono font-bold">{valueLabel(conflict.openedValue)}</dd>
                <dt>Cantidad actual del servidor</dt><dd className="font-mono font-bold">{valueLabel(conflict.currentValue)}</dd>
                <dt>Valor que intentas guardar</dt><dd className="font-mono font-bold">{valueLabel(conflict.attemptedValue)}</dd>
              </dl>
              {conflict.field === 'stock' && <Button type="button" variant="outline" disabled={busy} onClick={() => onApplyManualDelta(conflict)} className="mt-3 min-h-10 w-full border-amber-500 bg-white text-slate-900 hover:bg-amber-100">
                Aplicar mi diferencia como ajuste manual auditado
              </Button>}
            </section>
          ))}
          {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}
          <p className="text-xs leading-relaxed text-slate-600">El ajuste manual aplica la diferencia sobre el stock vigente mediante la validación de reservas y el registro de auditoría existentes.</p>
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)} className="border-slate-300 bg-white text-slate-800 hover:bg-slate-100">Seguir revisando</Button>
          <Button type="button" disabled={busy} onClick={onUseServerValues} className="bg-amber-400 font-black text-slate-950 hover:bg-amber-300">Actualizar con valores del servidor</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
