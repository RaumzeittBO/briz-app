import { useEffect, useMemo, useState } from 'react';
import { Check, Search, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { Customer } from '@/context/StoreContext';

type CustomerOrigin = 'web' | 'manual' | 'unknown';

export function getCustomerOrigin(customer: Customer): CustomerOrigin {
  if (customer.registrationSource === 'web' || customer.authUid) return 'web';
  if (customer.registrationSource === 'manual') return 'manual';
  return 'unknown';
}

function mask(value: string, keep = 3): string {
  const clean = value.trim();
  if (!clean) return 'No registrado';
  return `${'•'.repeat(Math.max(3, clean.length - keep))}${clean.slice(-keep)}`;
}

const originLabel: Record<CustomerOrigin, string> = {
  web: 'Cliente web',
  manual: 'Registrado en tienda',
  unknown: 'Origen no determinado',
};

interface CustomerPickerDialogProps {
  open: boolean;
  customers: Customer[];
  initialSearch?: string;
  onOpenChange: (open: boolean) => void;
  onSelect: (customer: Customer) => void;
}

export function CustomerPickerDialog({ open, customers, initialSearch = '', onOpenChange, onSelect }: CustomerPickerDialogProps) {
  const [origin, setOrigin] = useState<CustomerOrigin>('web');
  const [search, setSearch] = useState('');
  useEffect(() => { if (open) setSearch(initialSearch); }, [initialSearch, open]);
  const query = search.trim().toLocaleLowerCase();
  const filtered = useMemo(() => customers.filter(customer => {
    if (getCustomerOrigin(customer) !== origin) return false;
    if (!query) return true;
    return [customer.name, customer.phone, customer.ci].some(value => String(value || '').toLocaleLowerCase().includes(query));
  }), [customers, origin, query]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88dvh] max-w-xl overflow-hidden border-slate-300 bg-white p-0 text-slate-900 shadow-2xl">
        <DialogHeader className="border-b border-slate-200 px-5 py-4 text-left">
          <DialogTitle className="text-lg font-black text-slate-950">Seleccionar cliente de la lista</DialogTitle>
          <p className="text-sm leading-5 text-slate-600">Busca por nombre, teléfono o CI. En los resultados los datos de contacto y CI aparecen parcialmente ocultos.</p>
        </DialogHeader>
        <div className="space-y-3 px-5 pt-4">
          <div role="tablist" aria-label="Procedencia del cliente" className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
            {(['web', 'manual', 'unknown'] as const).map(value => (
              <button key={value} type="button" role="tab" aria-selected={origin === value} onClick={() => setOrigin(value)}
                className={`min-h-10 rounded-lg px-2 py-2 text-xs font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${origin === value ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'}`}>
                {value === 'web' ? 'Clientes web' : value === 'manual' ? 'Registrados en tienda' : 'Origen no determinado'}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <Input autoFocus aria-label="Buscar por nombre, teléfono o CI" placeholder="Nombre, teléfono o CI" value={search} onChange={event => setSearch(event.target.value)}
              className="h-11 border-slate-300 bg-white pl-9 text-slate-950 placeholder:text-slate-500 focus-visible:ring-amber-500" />
          </div>
        </div>
        <div className="min-h-40 max-h-[48dvh] space-y-1 overflow-y-auto px-5 py-3" role="listbox" aria-label={originLabel[origin]}>
          {filtered.length ? filtered.map(customer => (
            <button key={customer.id} type="button" role="option" aria-selected="false" onClick={() => { onSelect(customer); onOpenChange(false); }}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left text-slate-900 hover:border-amber-400 hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2 font-bold text-slate-950">
                  <span className="truncate">{customer.name || 'Cliente sin nombre'}</span>
                  <Badge className="border border-slate-300 bg-slate-100 text-[10px] text-slate-700">{originLabel[origin]}</Badge>
                </span>
                <span className="mt-1 block text-xs text-slate-600">Tel. {mask(customer.phone)} · CI {mask(customer.ci, 2)}</span>
                {customer.store && <span className="mt-0.5 block text-xs text-slate-600">Sucursal: {customer.store}</span>}
              </span>
              <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-700" />
            </button>
          )) : (
            <div className="flex min-h-40 flex-col items-center justify-center gap-2 text-center text-slate-600">
              <Users aria-hidden="true" className="h-7 w-7 text-slate-400" />
              <p className="text-sm font-semibold">No se encontraron clientes en esta lista.</p>
              {query && <p className="text-xs">Prueba otra búsqueda o revisa las otras procedencias.</p>}
            </div>
          )}
        </div>
        <div className="flex justify-end border-t border-slate-200 px-5 py-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} className="border-slate-300 bg-white text-slate-800 hover:bg-slate-100">Cancelar</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
