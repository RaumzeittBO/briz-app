import { useMemo, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Search, Plus, Edit, Trash2, Image as ImageIcon, Bike, Wrench, Layers, X, Settings, GripVertical, ShieldCheck, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useStore } from '@/context/StoreContext';
import type { InventoryItem, ComboProduct, WheelSizeEntry, ComboComponent } from '@/context/StoreContext';
import { getRentalInventoryDemands, findComboComponentItem, getComboAvailabilityDiagnostics } from '@/lib/rentalAvailability';
import { validateComboComponentLink } from '@/lib/comboComponentLink';
import { describeComboAvailabilityIssue } from '@/lib/comboAvailabilityStatus';
import { InventoryDraftConflictError, createInventoryDraftPatch, getInventoryContentFieldsToClear, rebaseInventoryDraftAfterConflict, type WheelSizeDraftConflict } from '@/lib/inventoryDraft';
import { InventoryDraftConflictDialog } from '@/components/admin/InventoryDraftConflictDialog';
import { hasConfiguredRentalAddonPrice, isEligibleRentalAddon } from '@/lib/rentalAddonEligibility';
import { nextWheelSize, SUPPORTED_WHEEL_SIZES, validateUniqueWheelSizes } from '@/lib/inventoryWheelSizes';

import { FileUploader } from '@/components/ui/file-uploader';
import { useNavigate } from 'react-router-dom';

import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';

const NON_BIKE_CATEGORIES = new Set(['Accesorios', 'Combinados']);


function defaultBike(): InventoryItem {
  return { id: `inv_${Date.now()}_${Math.random().toString(36).slice(2,7)}`, itemType:'bike', name:'', description:'', imageUrl:'', additionalImageUrls:[], active:true, availableForRental:true, availableForSale:false, hasWheelSizes:true, wheelSizes:[{size:'26',stock:0}], maintenanceStock:0, pricePerHour:0, priceFrom5thHour:0, pricePerDay:0, pricePerWeek:0, pricePerMonth:0, price1Hour:0, price2Hours:0, price3Hours:0, price4Hours:0, price8Hours:0, price24Hours:0, price1Week:0, price1Month:0 };
}
function defaultAccessory(): InventoryItem {
  return { id: `inv_${Date.now()}_${Math.random().toString(36).slice(2,7)}`, itemType:'accessory', name:'', description:'', imageUrl:'', additionalImageUrls:[], active:true, availableForRental:false, rentalCatalog:true, availableForSale:false, hasWheelSizes:false, stock:0, maintenanceStock:0, individualRentalPrice:20, addonFlatPrice:10, addonPricingMode:'flat', pricePerHour:0, priceFrom5thHour:0, pricePerDay:0, pricePerWeek:0, pricePerMonth:0, price1Hour:0, price2Hours:0, price3Hours:0, price4Hours:0, price8Hours:0, price24Hours:0, price1Week:0, price1Month:0 };
}
function defaultCombo(): ComboProduct {
  return { id: `combo_${Date.now()}_${Math.random().toString(36).slice(2,7)}`, name:'', description:'', imageUrl:'', additionalImageUrls:[], active:true, availableForRental:true, availableForSale:false, components:[], pricePerHour:0, priceFrom5thHour:0, pricePerDay:0, pricePerWeek:0, pricePerMonth:0, price1Hour:0, price2Hours:0, price3Hours:0, price4Hours:0, price8Hours:0, price24Hours:0, price1Week:0, price1Month:0 };
}

const toEditableNumber = (value: unknown) => value === '' || value === undefined || value === null ? '' : Number(value);
const toStoredNumber = (value: unknown, fallback = 0) => value === '' || value === undefined || value === null ? fallback : Number(value);

function PriceFields({ editItem, setEditItem }: any) {
  const individualByDuration = editItem.id === 'acc_remolque_mascotas' || editItem.individualRentalRates !== undefined;
  const handlePriceChange = (key: string, rawValue: string) => {
    const value = rawValue === '' ? '' : Number(rawValue);
    const updates: any = { [key]: value };
    if (key === 'price1Hour') updates.pricePerHour = value;
    else if (key === 'price24Hours') updates.pricePerDay = value;
    else if (key === 'price1Week') updates.pricePerWeek = value;
    else if (key === 'price1Month') updates.pricePerMonth = value;
    setEditItem({ ...editItem, ...updates });
  };

  const fields = [
    { l: '1 Hora', k: 'price1Hour' },
    { l: '2 Horas', k: 'price2Hours' },
    { l: '3 Horas', k: 'price3Hours' },
    { l: '4 Horas', k: 'price4Hours' },
    { l: '8 Horas', k: 'price8Hours' },
    { l: '24 Horas (1 Día)', k: 'price24Hours' },
    { l: '1 Semana', k: 'price1Week' },
    { l: '1 Mes', k: 'price1Month' },
    { l: 'Hora adicional (5ta+)', k: 'priceFrom5thHour' }
  ];

  return (
    <div className="space-y-4">
      {(editItem.availableForRental || editItem.itemType === 'accessory') && (
        <div className="space-y-4">
          <h4 className="text-xs font-black text-brand-yellow uppercase tracking-widest">
            {editItem.itemType === 'accessory' ? 'Tarifas del Accesorio (Dos Modalidades)' : 'Precios de Alquiler (Bs.)'}
          </h4>

          {editItem.itemType === 'accessory' ? (
            <div className="space-y-4">
              {/* Modalidad 1: Alquiler Individual */}
              <div className="bg-brand-yellow/10 border border-brand-yellow/25 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs text-brand-yellow font-black uppercase">
                    Modalidad 1: Alquiler Individual (Sin Bicicleta)
                  </Label>
                  <Badge className="bg-brand-yellow/20 text-brand-yellow border-brand-yellow/30 text-[9px] font-black">
                    1 a 24 horas
                  </Badge>
                </div>
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox checked={individualByDuration} disabled={individualByDuration} onCheckedChange={enabled => {
                    if (enabled) setEditItem({ ...editItem, individualRentalRates: {} });
                  }} />
                  Tarifas individuales por duración
                </label>
                {individualByDuration ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {[1, 2, 3, 4, 8, 24].map(hours => <label key={hours} className="text-xs text-white/70">
                    {hours} h · Bs
                    <Input type="number" min="0" step="0.01" placeholder="Pendiente de configurar"
                      value={toEditableNumber(editItem.individualRentalRates?.[hours])}
                      onChange={event => {
                        const rates = { ...editItem.individualRentalRates };
                        if (event.target.value === '') delete rates[hours];
                        else rates[hours] = Number(event.target.value);
                        setEditItem({ ...editItem, individualRentalRates: rates });
                      }} />
                  </label>)}
                </div> : <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                  <div>
                    <Label className="text-[10px] text-white/60 font-bold uppercase">
                      Tarifa Plana (Bs.)
                    </Label>
                    <Input
                      type="number"
                      min={0}
                      placeholder="20 Bs. (predeterminado)"
                      value={toEditableNumber(editItem.individualRentalPrice)}
                      onChange={e => handlePriceChange('individualRentalPrice', e.target.value)}
                      className="bg-black/40 border-white/10 h-10 font-bold text-brand-yellow rounded-xl mt-1"
                    />
                  </div>
                  <p className="text-[10px] text-white/50 leading-relaxed">
                    Mismo importe de 1 a 24 horas. El cliente no necesita agregar bicicleta. No permite alquiler semanal ni mensual.
                  </p>
                </div>}
              </div>

              {/* Modalidad 2: Accesorio Complementario */}
              <div className="bg-white/5 border border-white/10 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-xs text-white font-black uppercase">
                    Modalidad 2: Complemento (Con Bicicleta)
                  </Label>
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-white/80">
                    <input
                      type="checkbox"
                      checked={Boolean(editItem.rentalAddonFree)}
                      onChange={e => setEditItem({ ...editItem, rentalAddonFree: e.target.checked })}
                      className="rounded accent-brand-yellow"
                    />
                    Gratis como complemento
                  </label>
                </div>

                {!editItem.rentalAddonFree && (
                  <div className="space-y-3 pt-1 border-t border-white/5">
                    <div className="flex gap-4">
                      <label className="flex items-center gap-2 text-xs font-bold text-white/70 cursor-pointer">
                        <input
                          type="radio"
                          name="addonPricingMode"
                          checked={editItem.addonPricingMode !== 'hourly' && editItem.addonPricingMode !== 'duration'}
                          onChange={() => setEditItem({ ...editItem, addonPricingMode: 'flat' })}
                          className="accent-brand-yellow"
                        />
                        Monto fijo por alquiler
                      </label>
                      <label className="flex items-center gap-2 text-xs font-bold text-white/70 cursor-pointer">
                        <input
                          type="radio"
                          name="addonPricingMode"
                          checked={editItem.addonPricingMode === 'hourly'}
                          onChange={() => setEditItem({ ...editItem, addonPricingMode: 'hourly' })}
                          className="accent-brand-yellow"
                        />
                        Tarifa por hora
                      </label>
                      <label className="flex items-center gap-2 text-xs font-bold text-white/70">
                        <input type="radio" name="addonPricingMode" checked={editItem.addonPricingMode === 'duration'}
                          onChange={() => setEditItem({ ...editItem, addonPricingMode: 'duration' })} className="accent-brand-yellow" />
                        Tarifa por duración
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {editItem.addonPricingMode === 'duration' ? fields.map(field => (
                        <label key={field.k} className="text-xs text-white/70">
                          {field.l} · Bs
                          <Input type="number" min={0} step="0.01" placeholder="Pendiente de configurar"
                            value={toEditableNumber(editItem[field.k])}
                            onChange={event => handlePriceChange(field.k, event.target.value)} />
                        </label>
                      )) : editItem.addonPricingMode === 'hourly' ? (
                        <div>
                          <Label className="text-[10px] text-white/60 font-bold uppercase">
                            Suplemento por Hora (Bs./h)
                          </Label>
                          <Input
                            type="number"
                            min={0}
                            placeholder="Ej. 5 Bs./hora (Canasta)"
                            value={toEditableNumber(editItem.pricePerHour)}
                            onChange={e => handlePriceChange('pricePerHour', e.target.value)}
                            className="bg-black/40 border-white/10 h-10 font-bold text-brand-yellow rounded-xl mt-1"
                          />
                        </div>
                      ) : (
                        <div>
                          <Label className="text-[10px] text-white/60 font-bold uppercase">
                            Suplemento Fijo (Bs.)
                          </Label>
                          <Input
                            type="number"
                            min={0}
                            placeholder="Ej. 10 Bs. (Casco, Candado, Luces, Portacelular)"
                            value={toEditableNumber(editItem.addonFlatPrice)}
                            onChange={e => handlePriceChange('addonFlatPrice', e.target.value)}
                            className="bg-black/40 border-white/10 h-10 font-bold text-brand-yellow rounded-xl mt-1"
                          />
                        </div>
                      )}
                      <p className="text-[10px] text-white/50 leading-relaxed self-center">
                        {editItem.id?.includes('canasta') || editItem.name?.toLowerCase().includes('canasta')
                          ? 'Canasta: tarifa especial de Bs 5/h en bicis urbanas; no se duplica si ya forma parte de una combinada.'
                          : 'Configura si este suplemento se cobra como tarifa fija por servicio o por cada hora de uso.'}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {fields.map(p => (
                <div key={p.k} className="space-y-1">
                  <Label className="text-[10px] text-white/40 font-bold uppercase">{p.l}</Label>
                  <Input
                    type="number"
                    min={0}
                    value={toEditableNumber((editItem as any)[p.k])}
                    onChange={e => handlePriceChange(p.k, e.target.value)}
                    className="bg-black/40 border-white/10 h-10 font-bold text-brand-yellow rounded-xl"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

    </div>
  );
}

function normalizeInventoryDraft(draft: any) {
  const numericKeys = [
    'stock',
    'maintenanceStock',
    'addonFlatPrice',
    'individualRentalPrice',
    'salePrice',
    'pricePerHour',
    'priceFrom5thHour',
    'pricePerDay',
    'pricePerWeek',
    'pricePerMonth',
    'price1Hour',
    'price2Hours',
    'price3Hours',
    'price4Hours',
    'price8Hours',
    'price24Hours',
    'price1Week',
    'price1Month',
  ];

  const normalized = { ...draft };
  numericKeys.forEach(key => {
    if (key in normalized) normalized[key] = Math.max(0, toStoredNumber(normalized[key], 0));
  });
  if (normalized.individualRentalRates) {
    normalized.individualRentalRates = Object.fromEntries([1, 2, 3, 4, 8, 24].flatMap(hours => {
      const value = Number(normalized.individualRentalRates[hours]);
      return Number.isFinite(value) && value > 0 ? [[hours, value]] : [];
    }));
  }
  if (Array.isArray(normalized.wheelSizes)) {
    normalized.wheelSizes = normalized.wheelSizes.map((ws: WheelSizeEntry) => ({
      ...ws,
      stock: Math.max(0, toStoredNumber((ws as any).stock, 0)),
    }));
  }
  if (Array.isArray(normalized.components)) {
    normalized.components = normalized.components.map((component: ComboComponent) => ({
      ...component,
      quantity: Math.max(1, toStoredNumber((component as any).quantity, 1)),
    }));
  }
  return normalized;
}

export default function InventoryPage() {
  const navigate = useNavigate();
  const { 
    adminStoreScope, inventory, combos, rentals, serviceOrders, addInventoryItem, updateInventoryItem, getInventoryItem, deleteInventoryItem, releaseUnlinkedMaintenanceUnit, reconcileMaintenanceDiscrepancy,
    addCombo, updateCombo, deleteCombo, getComboAvailabilityReport, adjustInventoryStock,
    bikeCategories, accessoryCategories, addBikeCategory, addAccessoryCategory, deleteBikeCategory, updateBikeCategory, reorderBikeCategories,
    categoryTranslations, updateCategoryTranslation
  } = useStore();

  const [tab, setTab] = useState('bikes');
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState<{open:boolean; mode:'add'|'edit'; type:'bike'|'accessory'|'combo'}>({open:false,mode:'add',type:'bike'});
  const [editItem, setEditItem] = useState<any>(null);
  const [editBaseline, setEditBaseline] = useState<any>(null);
  const [pendingImageUploads, setPendingImageUploads] = useState(0);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftConflict, setDraftConflict] = useState<InventoryDraftConflictError | null>(null);
  const [draftConflictBusy, setDraftConflictBusy] = useState(false);
  const [draftConflictError, setDraftConflictError] = useState('');
  const [draftNotice, setDraftNotice] = useState('');
  const [releasingMaintenanceKey, setReleasingMaintenanceKey] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<{id:string; type:string; name:string} | null>(null);
  const [stockManagerCombo, setStockManagerCombo] = useState<ComboProduct | null>(null);
  const [stockWindow, setStockWindow] = useState({ date: '', time: '10:00', duration: '1 hora' });
  const [stockDeltas, setStockDeltas] = useState<Record<string, string>>({});
  const [stockManagerError, setStockManagerError] = useState('');
  const [stockManagerNotice, setStockManagerNotice] = useState('');
  const [stockSavingKey, setStockSavingKey] = useState('');

  const [reconcileModalItem, setReconcileModalItem] = useState<InventoryItem | null>(null);
  const [reconciliationReason, setReconciliationReason] = useState('');
  const [reconciliationConfirm, setReconciliationConfirm] = useState(false);
  const [reconciliationLoading, setReconciliationLoading] = useState(false);
  const [reconciliationError, setReconciliationError] = useState('');
  const [reconciliationSuccess, setReconciliationSuccess] = useState('');

  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<string | null>(null);
  const [editingVal, setEditingVal] = useState("");
  const [editingEnglishCategory, setEditingEnglishCategory] = useState<string | null>(null);
  const [englishCategoryVal, setEnglishCategoryVal] = useState("");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  const getMaintenanceDiscrepancy = (item: InventoryItem) => {
    const activeOrders = serviceOrders.filter(o => o.inventoryItemId === item.id && o.ownership === 'briz' && !o.inventoryReleased && !['Listo', 'Cancelado'].includes(o.status));
    const activeCount = activeOrders.reduce((sum, o) => sum + Math.max(1, Number(o.quantity || o.maintenanceQuantity) || 1), 0);
    const rootMaint = Number(item.maintenanceStock || 0);
    const wheelMaintTotal = item.hasWheelSizes && item.wheelSizes
      ? item.wheelSizes.reduce((s, w) => s + Number(w.maintenanceStock || 0), 0)
      : 0;

    const hasRootVsWheelDiscrepancy = item.hasWheelSizes && rootMaint !== wheelMaintTotal;
    const hasOrphanMaintenance = rootMaint > activeCount || Boolean(item.hasWheelSizes && (item.wheelSizes || []).some(w => {
      const ordersForWheel = activeOrders.filter(o => o.wheelSize === w.size).reduce((s, o) => s + Math.max(1, Number(o.quantity || o.maintenanceQuantity) || 1), 0);
      return Number(w.maintenanceStock || 0) > ordersForWheel;
    }));

    if (hasRootVsWheelDiscrepancy || hasOrphanMaintenance) {
      return {
        hasDiscrepancy: true,
        rootMaint,
        activeCount,
        wheelMaintTotal,
        hasRootVsWheelDiscrepancy,
        description: rootMaint > 0 && activeCount === 0
          ? `Figura con ${rootMaint} unidad(es) en taller pero no tiene órdenes activas. Reintegrar sumaría existencias duplicadas.`
          : `Discrepancia entre registro de taller (${rootMaint}) y órdenes activas (${activeCount}).`
      };
    }
    return { hasDiscrepancy: false, rootMaint, activeCount, wheelMaintTotal, description: '' };
  };

  const bikes = inventory.filter(i => i.itemType === 'bike' && (!i.availableForSale || i.availableForRental));
  const accessories = inventory.filter(i => i.itemType === 'accessory' && isEligibleRentalAddon(i, combos));
  const accessoriesMissingRentalPrice = useMemo(() => inventory.filter(item => item.active
    && isEligibleRentalAddon(item, combos) && !hasConfiguredRentalAddonPrice(item)), [inventory, combos]);
  const q = search.toLowerCase();
  const filteredBikes = bikes.filter(b => b.name.toLowerCase().includes(q));
  const filteredAccessories = accessories.filter(a => a.name.toLowerCase().includes(q));
  const filteredCombos = combos.filter(c => c.name.toLowerCase().includes(q) && (!c.availableForSale || c.availableForRental));

  // Active rental demand calculation for read-only stock reconciliation
  const activeDemandsByItem = useMemo(() => {
    const map = new Map<string, { total: number; byWheelSize: Record<string, number>; reservationCodes: string[] }>();
    const activeRentals = rentals.filter(
      r => r.status === 'confirmed' || r.status === 'Confirmado' || r.status === 'delivered' || r.status === 'Entregado'
    );

    for (const r of activeRentals) {
      const demands = getRentalInventoryDemands(r, inventory, combos);
      for (const d of demands) {
        const current = map.get(d.itemId) || { total: 0, byWheelSize: {}, reservationCodes: [] };
        current.total += d.quantity;
        if (d.wheelSize) {
          current.byWheelSize[d.wheelSize] = (current.byWheelSize[d.wheelSize] || 0) + d.quantity;
        }
        const code = r.reservationCode || r.id.slice(-6);
        if (!current.reservationCodes.includes(code)) {
          current.reservationCodes.push(code);
        }
        map.set(d.itemId, current);
      }
    }
    return map;
  }, [rentals, inventory, combos]);

  const maintenanceAllocatedByResource = useMemo(() => {
    const allocated = new Map<string, number>();
    serviceOrders.filter(order => order.ownership === 'briz' && !order.inventoryReleased && order.inventoryItemId).forEach(order => {
      const key = `${order.inventoryItemId}::${order.wheelSize || ''}`;
      allocated.set(key, (allocated.get(key) || 0) + Math.max(0, Number(order.quantity || order.maintenanceQuantity) || 0));
    });
    return allocated;
  }, [serviceOrders]);

  const handleReleaseUnlinkedMaintenance = async (item: InventoryItem, wheelSize?: string) => {
    const key = `${item.id}::${wheelSize || ''}`;
    if (!window.confirm(`¿Confirmas que una unidad de ${item.name}${wheelSize ? ` aro ${wheelSize}` : ''} ya está reparada y vuelve al inventario disponible?`)) return;
    setReleasingMaintenanceKey(key);
    try {
      await releaseUnlinkedMaintenanceUnit(item.id, wheelSize, crypto.randomUUID());
    } catch (error) {
      alert(error instanceof Error ? error.message : 'No se pudo reincorporar la unidad.');
    } finally {
      setReleasingMaintenanceKey('');
    }
  };

  const availableBikeCategories = useMemo(() => {
    const list = [...bikeCategories];
    inventory.forEach(item => {
      const isRentalItem = !item.availableForSale || item.availableForRental;
      if (isRentalItem && item.category && !list.includes(item.category)) {
        list.push(item.category);
      }
    });
    combos.forEach(combo => {
      const isRentalCombo = !combo.availableForSale || combo.availableForRental;
      if (isRentalCombo && combo.category && !list.includes(combo.category)) {
        list.push(combo.category);
      }
    });
    return list.filter(cat => cat.trim() && !NON_BIKE_CATEGORIES.has(cat));
  }, [bikeCategories, inventory, combos]);
  const availableAccessoryCategories = useMemo(() => {
    const categories = [...accessoryCategories];
    inventory.filter(item => item.itemType === 'accessory' && item.category).forEach(item => {
      if (!categories.some(category => category.toLocaleLowerCase() === item.category!.toLocaleLowerCase())) categories.push(item.category!);
    });
    return categories;
  }, [accessoryCategories, inventory]);

  const openAdd = (type: 'bike'|'accessory'|'combo') => {
    setEditItem(type==='bike'?defaultBike():type==='accessory'?defaultAccessory():defaultCombo());
    setEditBaseline(null);
    setPendingImageUploads(0);
    setModal({open:true,mode:'add',type});
  };
  const openEdit = (item: any, type: 'bike'|'accessory'|'combo') => {
    const snapshot = JSON.parse(JSON.stringify(item));
    setEditItem(snapshot);
    setEditBaseline(snapshot);
    setPendingImageUploads(0);
    setDraftConflict(null);
    setDraftConflictError('');
    setDraftNotice('');
    setModal({open:true,mode:'edit',type});
  };

  const handleSave = async () => {
    if (!editItem || pendingImageUploads > 0 || savingDraft) return;
    if (modal.type === 'bike' && editItem.hasWheelSizes) {
      try {
        validateUniqueWheelSizes(editItem.wheelSizes || []);
      } catch (error) {
        alert(error instanceof Error ? error.message : 'Verifica los tamaños de aro.');
        return;
      }
    }
    if (modal.type === 'combo') {
      const components = (editItem.components || []) as ComboComponent[];
      const ids = components.map(component => component.inventoryItemId).filter(Boolean);
      if (ids.length !== components.length || new Set(ids).size !== ids.length) {
        alert('Cada componente debe seleccionarse una sola vez.');
        return;
      }
      if (components.some(component => !Number.isInteger(Number(component.quantity)) || Number(component.quantity) < 1
        || !inventory.some(item => item.id === component.inventoryItemId && item.active))) {
        alert('Verifica que cada componente exista y tenga una cantidad entera mayor que cero.');
        return;
      }
      const original = modal.mode === 'edit' ? combos.find(combo => combo.id === editItem.id) : undefined;
      const changedComponents = components.filter((component, index) => original?.components[index]?.inventoryItemId !== component.inventoryItemId);
      for (const component of changedComponents) {
        const item = inventory.find(candidate => candidate.id === component.inventoryItemId);
        const previousId = original?.components[components.indexOf(component)]?.inventoryItemId || '';
        const comboStore = String(('store' in editItem ? editItem.store : undefined) || 'all');
        const linkValidation = validateComboComponentLink(previousId, item, comboStore);
        if (!linkValidation.valid) {
          alert(linkValidation.reason);
          return;
        }
      }
    }
    let acknowledgeUnusual = false;
    if (modal.type === 'combo' && 'components' in editItem && (modal.mode === 'add'
      || JSON.stringify(editItem.components) !== JSON.stringify((editBaseline as Partial<ComboProduct> | undefined)?.components))) {
      const unusual = editItem.components.flatMap((part: ComboComponent) => {
        const item = inventory.find(candidate => candidate.id === part.inventoryItemId);
        if (!item) return [];
        const stock = item.hasWheelSizes
          ? (item.wheelSizes || []).reduce((sum, wheel) => sum + Number(wheel.stock || 0), 0)
          : Number(item.stock || 0);
        return part.quantity >= 3 || (stock > 1 && part.quantity === stock) || (stock > 0 && part.quantity > stock)
          ? [item.name + ': ' + part.quantity + ' por alquiler, ' + stock + ' en existencias'] : [];
      });
      if (unusual.length) {
        acknowledgeUnusual = window.confirm('Confirma las cantidades que se consumirán en cada alquiler. ' + unusual.join(' · '));
        if (!acknowledgeUnusual) return;
      }
    }
    const draft = normalizeInventoryDraft(editItem);
    const fieldsToClear = modal.mode === 'edit'
      ? getInventoryContentFieldsToClear(editBaseline || {}, draft)
      : [];
    if (fieldsToClear.length > 0 && !window.confirm(
      `Vas a eliminar contenido existente (${fieldsToClear.join(', ')}). ¿Confirmas que deseas borrar estos campos?`,
    )) return;
    setDraftConflictError('');
    setDraftNotice('');
    setSavingDraft(true);
    try {
      if (modal.mode === 'add') {
        if (modal.type === 'combo') await addCombo(draft, acknowledgeUnusual);
        else await addInventoryItem(draft);
      } else {
        const patch = createInventoryDraftPatch(editBaseline || {}, draft);
        if (Object.keys(patch).length > 0) {
          if (modal.type === 'combo') await updateCombo(draft.id, patch, editBaseline, acknowledgeUnusual);
          else await updateInventoryItem(draft.id, patch, editBaseline);
        }
      }
      setModal(current => ({ ...current, open: false }));
    } catch (error) {
      if (error instanceof InventoryDraftConflictError) {
        setDraftConflict(error);
      } else {
        alert(error instanceof Error ? error.message : 'No se pudo guardar el producto.');
      }
    } finally {
      setSavingDraft(false);
    }
  };

  const useServerInventoryValues = async () => {
    if (!draftConflict || !editItem || !editBaseline) return;
    setDraftConflictBusy(true);
    setDraftConflictError('');
    try {
      const current = await getInventoryItem(editItem.id);
      if (!current) throw new Error('No se encontró el producto en el servidor.');
      setEditItem(rebaseInventoryDraftAfterConflict(editBaseline, editItem, current, draftConflict.conflicts));
      setEditBaseline(current);
      setDraftConflict(null);
      setDraftNotice('Se actualizaron los valores del servidor. Revisa el formulario; tus cambios no conflictivos se conservaron.');
    } catch (error) {
      setDraftConflictError(error instanceof Error ? error.message : 'No se pudieron actualizar los valores del servidor.');
    } finally {
      setDraftConflictBusy(false);
    }
  };

  const applyManualInventoryDelta = async (conflict: WheelSizeDraftConflict) => {
    if (!draftConflict || !editItem || !editBaseline || !conflict.wheelSize) return;
    const delta = Number(conflict.attemptedValue) - Number(conflict.openedValue);
    if (!Number.isInteger(delta) || delta === 0) return;
    setDraftConflictBusy(true);
    setDraftConflictError('');
    try {
      await adjustInventoryStock(editItem.id, delta, conflict.wheelSize);
      const current = await getInventoryItem(editItem.id);
      if (!current) throw new Error('No se encontró el producto después del ajuste.');
      const remaining = draftConflict.conflicts.filter(candidate => candidate !== conflict);
      const rebased = rebaseInventoryDraftAfterConflict(editBaseline, editItem, current, draftConflict.conflicts);
      setEditItem(rebased);
      setEditBaseline(current);
      if (remaining.length > 0) {
        setDraftConflict(new InventoryDraftConflictError(remaining, current as unknown as Record<string, unknown>));
      } else {
        setDraftConflict(null);
        setDraftNotice(`Se aplicó y auditó el ajuste de ${delta > 0 ? '+' : ''}${delta} unidades al aro ${conflict.wheelSize}. Revisa y guarda los demás cambios.`);
      }
    } catch (error) {
      setDraftConflictError(error instanceof Error ? error.message : 'No se pudo aplicar el ajuste manual.');
    } finally {
      setDraftConflictBusy(false);
    }
  };

  const trackImageUpload = (uploading: boolean) => {
    setPendingImageUploads(current => Math.max(0, current + (uploading ? 1 : -1)));
  };

  const handleDelete = () => {
    if (!deleteConfirm) return;
    const { id, type } = deleteConfirm;
    if (type === 'combo') {
      deleteCombo(id);
    } else {
      deleteInventoryItem(id);
    }
    setDeleteConfirm(null);
  };

  const handleStockAdjustment = async (item: InventoryItem, deltaText: string, wheelSize?: string) => {
    const delta = Number(deltaText);
    const key = `${item.id}::${wheelSize || ''}`;
    const sharedCombos = combos.filter(combo => combo.id !== stockManagerCombo?.id
      && combo.active && combo.availableForRental
      && combo.components.some(component => component.inventoryItemId === item.id));
    if (!Number.isInteger(delta) || delta === 0) {
      setStockManagerError('Indica cuántas unidades incorporar o retirar.');
      return;
    }
    if (sharedCombos.length > 0 && !window.confirm(`Este componente también se usa en ${sharedCombos.map(combo => combo.name).join(', ')}. El ajuste afectará la capacidad de esos combinados. ¿Continuar?`)) return;
    setStockSavingKey(key);
    setStockManagerError('');
    setStockManagerNotice('');
    try {
      await adjustInventoryStock(item.id, delta, wheelSize);
      setStockDeltas(current => ({ ...current, [key]: '' }));
      setStockManagerNotice('Stock actualizado y auditado. La capacidad de los combinados se recalculará con el inventario físico.');
    } catch (error) {
      setStockManagerError(error instanceof Error ? error.message : 'No se pudo ajustar el stock. Revisa las reservas antes de intentarlo nuevamente.');
    } finally {
      setStockSavingKey('');
    }
  };


  // Wheel size helpers
  const addWheelSize = () => {
    const ws = editItem.wheelSizes || [];
    const next = nextWheelSize(ws);
    setEditItem({...editItem, wheelSizes:[...ws, {size:next, stock:0}]});
  };
  const removeWheelSize = (idx:number) => {
    const ws = [...(editItem.wheelSizes||[])];
    ws.splice(idx,1);
    setEditItem({...editItem, wheelSizes:ws});
  };
  const updateWS = (idx:number, field:string, val:any) => {
    const ws = [...(editItem.wheelSizes||[])].map((w:WheelSizeEntry)=>({...w}));
    (ws[idx] as any)[field] = val;
    setEditItem({...editItem, wheelSizes:ws});
  };

  // Combo component helpers
  const addComponent = () => {
    setEditItem({...editItem, components:[...editItem.components, {inventoryItemId:'', quantity:1, requiresWheelSize:false}]});
  };
  const removeComponent = (idx:number) => {
    if (editItem.components.length <= 1) return;
    const c = [...editItem.components]; c.splice(idx,1);
    setEditItem({...editItem, components:c});
  };
  const updateComponent = (idx:number, updates:Partial<ComboComponent>) => {
    const c = editItem.components.map((comp:ComboComponent, i:number) => i===idx ? {...comp,...updates} : comp);
    setEditItem({...editItem, components:c});
  };

  const ItemRow = ({item, type, openEdit, setDeleteConfirm}:{item:InventoryItem; type:'bike'|'accessory'; openEdit:any; setDeleteConfirm:any}) => {
    const activeDemand = activeDemandsByItem.get(item.id);
    const maintCount = Number(item.maintenanceStock || 0);
    const unlinkedMaintenance = item.hasWheelSizes
      ? (item.wheelSizes || []).filter(wheel => Number(wheel.maintenanceStock || 0) > (maintenanceAllocatedByResource.get(`${item.id}::${wheel.size}`) || 0))
      : maintCount > (maintenanceAllocatedByResource.get(`${item.id}::`) || 0);
    const availableNow = item.hasWheelSizes
      ? (item.wheelSizes || []).reduce((sum, wheel) => sum + Number(wheel.stock || 0), 0)
      : Number(item.stock || 0);
    const physicalTotal = availableNow + (activeDemand?.total || 0) + maintCount;
    return (
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 bg-white/75 backdrop-blur rounded-2xl border border-brand-yellow/20 hover:border-brand-yellow/60 transition-all shadow-sm">
        <div className="flex items-center gap-4 flex-1 min-w-0">
          <div className="w-14 h-14 bg-[#FFF9E8] rounded-xl overflow-hidden flex items-center justify-center border border-brand-yellow/20 shrink-0">
            {item.imageUrl ? <img src={item.imageUrl} alt={item.name} className="w-full h-full object-cover"/> : <ImageIcon className="w-5 h-5 text-brand-charcoal/30"/>}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-brand-charcoal font-black text-sm truncate">{item.name}</p>
            <div className="flex flex-wrap gap-1.5 mt-1 items-center">
              {item.hasWheelSizes && item.wheelSizes ? item.wheelSizes.map(ws=>(
                <Badge key={ws.size} className="bg-brand-yellow/15 text-brand-charcoal border-brand-yellow/30 text-[10px] font-black rounded-md">
                  Aro {ws.size}: {ws.stock} disp.
                </Badge>
              )) : (
                <span className="text-brand-charcoal font-black text-sm">Disponible: {item.stock ?? 0}</span>
              )}
              {activeDemand && activeDemand.total > 0 && (
                <Badge className="bg-blue-500/15 text-blue-700 border-blue-500/30 text-[10px] font-black rounded-md">
                  En alquiler: {activeDemand.total}
                </Badge>
              )}
              {maintCount > 0 && (
                <Badge className="bg-amber-500/20 text-amber-800 border-amber-500/40 text-[10px] font-black rounded-md">
                  En taller/dañado: {maintCount}
                </Badge>
              )}
              {type === 'bike' && <Badge className="bg-brand-charcoal/5 text-brand-charcoal border-brand-charcoal/10 text-[10px] font-black rounded-md">Flota física: {physicalTotal}</Badge>}
              {(() => {
                const disc = getMaintenanceDiscrepancy(item);
                if (!disc.hasDiscrepancy) return null;
                return (
                  <Button
                    size="sm"
                    onClick={() => {
                      setReconcileModalItem(item);
                      setReconciliationReason('');
                      setReconciliationConfirm(false);
                      setReconciliationError('');
                      setReconciliationSuccess('');
                    }}
                    className="h-7 rounded-lg bg-amber-500/20 text-amber-950 px-2 text-[10px] font-black hover:bg-amber-500/30 border border-amber-500/40 flex items-center gap-1"
                  >
                    <ShieldCheck className="w-3 h-3 text-amber-700" /> Conciliación extraordinaria
                  </Button>
                );
              })()}
              {type === 'bike' && item.hasWheelSizes && Array.isArray(unlinkedMaintenance) && unlinkedMaintenance.map(wheel => {
                const key = `${item.id}::${wheel.size}`;
                const disc = getMaintenanceDiscrepancy(item);
                if (disc.hasDiscrepancy && disc.activeCount === 0) return null;
                return <Button key={key} size="sm" disabled={releasingMaintenanceKey === key} onClick={() => handleReleaseUnlinkedMaintenance(item, wheel.size)} className="h-7 rounded-lg bg-emerald-100 px-2 text-[10px] font-bold text-emerald-800 hover:bg-emerald-200">
                  {releasingMaintenanceKey === key ? 'Guardando…' : `Reintegrar aro ${wheel.size}`}
                </Button>;
              })}
              {type === 'bike' && !item.hasWheelSizes && unlinkedMaintenance === true && !getMaintenanceDiscrepancy(item).hasDiscrepancy && <Button size="sm" disabled={releasingMaintenanceKey === `${item.id}::`} onClick={() => handleReleaseUnlinkedMaintenance(item)} className="h-7 rounded-lg bg-emerald-100 px-2 text-[10px] font-bold text-emerald-800 hover:bg-emerald-200">
                {releasingMaintenanceKey === `${item.id}::` ? 'Guardando…' : 'Reintegrar unidad reparada'}
              </Button>}
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          <Badge className={`shrink-0 rounded-full px-3 py-1 text-[9px] font-black uppercase ${item.active?'bg-green-500/10 text-green-600 border-green-500/20':'bg-red-500/10 text-red-500 border-red-500/20'}`}>
            {item.active?'Activo':'Inactivo'}
          </Badge>
          <div className="flex gap-1 shrink-0">
            {type === 'bike' && <Button type="button" size="sm" onClick={() => {
              const params = new URLSearchParams({ new: 'briz', inventoryItemId: item.id, store: item.store || (adminStoreScope === 'all' ? '' : adminStoreScope) });
              if (item.hasWheelSizes && item.wheelSizes?.[0]?.size) params.set('wheelSize', item.wheelSizes[0].size);
              navigate(`/admin/service?${params.toString()}`);
            }} className="h-9 rounded-xl bg-amber-100 px-3 text-xs font-black text-amber-900 hover:bg-amber-200"><Wrench className="mr-1.5 h-3.5 w-3.5"/>Enviar a taller</Button>}
            <Button variant="ghost" size="icon" aria-label={`Editar ${item.name}`} className="w-9 h-9 rounded-xl bg-brand-yellow/15 text-brand-charcoal hover:bg-brand-yellow" onClick={()=>openEdit(item,type)}><Edit className="w-4 h-4"/></Button>
            <Button variant="ghost" size="icon" className="w-9 h-9 rounded-xl bg-white/5 text-red-400/60 hover:bg-red-500 hover:text-white" onClick={()=>setDeleteConfirm({id:item.id, type, name:item.name})}><Trash2 className="w-4 h-4"/></Button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 pb-20">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-brand-yellow/25 pb-5">
        <div>
          <h1 className="text-3xl font-black text-brand-charcoal tracking-tight">Inventario</h1>
          <p className="text-brand-charcoal/55 text-sm font-medium">Consulta stock disponible, unidades en alquiler, taller y productos combinados.</p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-brand-charcoal/35"/>
          <Input placeholder="Buscar producto..." value={search} onChange={e=>setSearch(e.target.value)} className="pl-9 bg-white/75 border-brand-yellow/25 h-11 rounded-xl text-sm font-bold text-brand-charcoal"/>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className="bg-white/70 border border-brand-yellow/25 p-1.5 rounded-xl h-auto flex flex-wrap gap-1">
          <TabsTrigger value="bikes" className="rounded-lg px-4 py-2 text-xs font-black text-brand-charcoal/60 data-[state=active]:bg-brand-yellow data-[state=active]:text-brand-black flex items-center gap-2">
            <Bike className="w-4 h-4"/> Bicicletas ({bikes.length})
          </TabsTrigger>
          <TabsTrigger value="accessories" className="rounded-lg px-4 py-2 text-xs font-black text-brand-charcoal/60 data-[state=active]:bg-brand-yellow data-[state=active]:text-brand-black flex items-center gap-2">
            <Wrench className="w-4 h-4"/> Accesorios ({accessories.length})
          </TabsTrigger>
          <TabsTrigger value="combos" className="rounded-lg px-4 py-2 text-xs font-black text-brand-charcoal/60 data-[state=active]:bg-brand-yellow data-[state=active]:text-brand-black flex items-center gap-2">
            <Layers className="w-4 h-4"/> Combinados ({combos.length})
          </TabsTrigger>
          <TabsTrigger value="audit" className="rounded-lg px-4 py-2 text-xs font-black text-brand-charcoal/60 data-[state=active]:bg-brand-yellow data-[state=active]:text-brand-black flex items-center gap-2">
            <ShieldCheck className="w-4 h-4"/> Conciliación de Stock
          </TabsTrigger>
        </TabsList>

        {/* BIKES */}
        <TabsContent value="bikes" className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button onClick={()=>openAdd('bike')} className="bg-brand-yellow text-brand-black font-black rounded-xl h-10 px-5 hover:bg-brand-yellow/90">
              <Plus className="w-4 h-4 mr-2"/> Nueva Bicicleta
            </Button>
            <Button onClick={()=>setCategoryManagerOpen(true)} variant="outline" className="border-brand-yellow text-brand-yellow hover:bg-brand-yellow/10 font-black rounded-xl h-10 px-5 cursor-pointer">
              <Settings className="w-4 h-4 mr-2"/> Administrar Categorías
            </Button>
            <Button type="button" onClick={()=>navigate('/admin/service?scope=briz')} variant="outline" className="border-amber-500/40 text-amber-900 hover:bg-amber-100 font-black rounded-xl h-10 px-5">
              <Wrench className="w-4 h-4 mr-2"/> Bicicletas en taller ({serviceOrders.filter(order => order.ownership === 'briz' && !order.inventoryReleased).length})
            </Button>
          </div>
          {filteredBikes.length===0 ? <p className="text-center py-16 text-white/20 font-bold text-sm">No hay bicicletas registradas</p> : filteredBikes.map(b=><ItemRow key={b.id} item={b} type="bike" openEdit={openEdit} setDeleteConfirm={setDeleteConfirm}/>)}
        </TabsContent>

        {/* ACCESSORIES */}
        <TabsContent value="accessories" className="space-y-3">
          <Button onClick={()=>openAdd('accessory')} className="bg-brand-yellow text-brand-black font-black rounded-xl h-10 px-5 hover:bg-brand-yellow/90">
            <Plus className="w-4 h-4 mr-2"/> Nuevo Accesorio
          </Button>
          {accessoriesMissingRentalPrice.length > 0 && <section role="alert" className="rounded-2xl border border-amber-500/30 bg-amber-50 p-4 text-amber-950">
            <div className="flex items-start gap-3"><AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"/><div className="min-w-0 flex-1">
              <h3 className="font-black">{accessoriesMissingRentalPrice.length} accesorio(s) de alquiler necesitan tarifa</h3>
              <p className="mt-1 text-sm">Aparecerán en el paso 3, pero no se pueden reservar hasta configurar un precio válido o marcarlos explícitamente como gratuitos.</p>
              <div className="mt-3 flex flex-wrap gap-2">{accessoriesMissingRentalPrice.map(item => <Button key={item.id} type="button" size="sm" variant="outline" onClick={()=>openEdit(item,'accessory')} className="border-amber-700/30 bg-white text-amber-950 hover:bg-amber-100">Configurar: {item.name}</Button>)}</div>
            </div></div>
          </section>}
          {filteredAccessories.length===0 ? <p className="text-center py-16 text-white/20 font-bold text-sm">No hay accesorios registrados</p> : filteredAccessories.map(a=><ItemRow key={a.id} item={a} type="accessory" openEdit={openEdit} setDeleteConfirm={setDeleteConfirm}/>)}
        </TabsContent>

        {/* COMBOS */}
        <TabsContent value="combos" className="space-y-3">
          <Button onClick={()=>openAdd('combo')} className="bg-brand-yellow text-brand-black font-black rounded-xl h-10 px-5 hover:bg-brand-yellow/90">
            <Plus className="w-4 h-4 mr-2"/> Nuevo Combinado
          </Button>
          {filteredCombos.length===0 ? <p className="text-center py-16 text-white/20 font-bold text-sm">No hay productos combinados</p> : filteredCombos.map(c=>{
            const comboReport = getComboAvailabilityReport(c.id);
            const avail = comboReport.available;
            const availabilityLabel = describeComboAvailabilityIssue(comboReport, inventory);
            return (
              <div key={c.id} data-testid={`combo-row-${c.id}`} className="flex items-center gap-4 p-4 bg-white/75 backdrop-blur rounded-2xl border border-brand-yellow/20 hover:border-brand-yellow/60 transition-all shadow-sm">
                <div className="w-14 h-14 bg-[#FFF9E8] rounded-xl overflow-hidden flex items-center justify-center border border-brand-yellow/20 shrink-0">
                  {c.imageUrl ? <img src={c.imageUrl} alt={c.name} className="w-full h-full object-cover"/> : <Layers className="w-5 h-5 text-brand-charcoal/30"/>}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-brand-charcoal font-black text-sm truncate">{c.name}</p>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {c.components.map((comp,i)=>{
                      const item = inventory.find(inv=>inv.id===comp.inventoryItemId);
                          const rented = activeDemandsByItem.get(comp.inventoryItemId)?.total || 0;
                          const maintenance = Number(item?.maintenanceStock || 0);
                          const shelf = item?.hasWheelSizes && item.wheelSizes
                            ? item.wheelSizes.reduce((sum, wheel) => sum + Number(wheel.stock || 0), 0)
                            : Number(item?.stock || 0);
                          return <Badge key={i} className="bg-brand-charcoal/10 text-brand-charcoal text-[9px] font-bold border-0 rounded-md">
                            {comp.quantity}x {item?.name||'?'} · {shelf} disp. / {rented} alquil. / {maintenance} taller
                          </Badge>;
                    })}
                  </div>
                      <p className="mt-1 text-[10px] text-brand-charcoal/55">Capacidad calculada con los componentes físicos. Ajusta stock en la bicicleta o accesorio compartido; este combinado no tiene stock independiente.</p>
                </div>
                <div className="text-center shrink-0">
                  <p className="text-brand-charcoal font-black text-lg">{avail}</p>
                  {avail > 0
                    ? <p className="text-[9px] text-brand-charcoal/60 font-bold uppercase">{availabilityLabel}</p>
                    : <p role="status" className="max-w-36 text-[9px] text-amber-800 font-black uppercase leading-tight">{availabilityLabel}</p>}
                </div>
                <Badge className={`shrink-0 rounded-full px-3 py-1 text-[9px] font-black uppercase ${c.active?'bg-green-500/10 text-green-600 border-green-500/20':'bg-red-500/10 text-red-500 border-red-500/20'}`}>
                  {c.active?'Activo':'Inactivo'}
                </Badge>
                <div className="flex gap-1 shrink-0">
                  <Button type="button" size="sm" onClick={()=>{setStockManagerCombo(c);setStockDeltas({});setStockManagerError('');setStockManagerNotice('');}} className="h-9 rounded-xl bg-brand-yellow px-3 text-xs font-black text-brand-black hover:bg-brand-yellow/90">Gestionar stock</Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Editar componentes de ${c.name}`} className="w-9 h-9 rounded-xl bg-brand-yellow/15 text-brand-charcoal hover:bg-brand-yellow" onClick={()=>openEdit(c,'combo')}><Edit className="w-4 h-4"/></Button>
                  <Button variant="ghost" size="icon" className="w-9 h-9 rounded-xl bg-white/5 text-red-400/60 hover:bg-red-500 hover:text-white" onClick={()=>setDeleteConfirm({id:c.id, type:'combo', name:c.name})}><Trash2 className="w-4 h-4"/></Button>
                </div>
              </div>
            );
          })}
        </TabsContent>

        {/* STOCK RECONCILIATION / AUDIT (READ-ONLY) */}
        <TabsContent value="audit" className="space-y-4">
          <div className="bg-white/80 backdrop-blur border border-brand-yellow/30 rounded-2xl p-5 space-y-2">
            <div className="flex items-center gap-2 text-brand-charcoal font-black text-base">
              <ShieldCheck className="w-5 h-5 text-brand-yellow" />
              Diagnóstico de Conciliación de Stock en Tiempo Real (Solo Lectura)
            </div>
            <p className="text-xs text-brand-charcoal/70 font-medium">
              Esta herramienta compara el stock disponible actual con las unidades retenidas en alquileres activos (<code className="font-mono font-bold">Confirmado</code> / <code className="font-mono font-bold">Entregado</code>) y unidades en mantenimiento, calculando el patrimonio físico total estimado sin alterar ningún dato.
            </p>
          </div>

          <div className="bg-white/85 backdrop-blur border border-brand-yellow/25 rounded-2xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-brand-yellow/20 bg-brand-yellow/10 text-brand-charcoal font-black uppercase text-[10px]">
                    <th className="p-3.5">Producto</th>
                    <th className="p-3.5">Tipo</th>
                    <th className="p-3.5 text-center">Disponible en Tienda</th>
                    <th className="p-3.5 text-center">En Alquiler Activo</th>
                    <th className="p-3.5 text-center">En Taller / Dañado</th>
                    <th className="p-3.5 text-center">Flota Física Total</th>
                    <th className="p-3.5">Reservas Activas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 font-medium text-brand-charcoal">
                  {[...bikes, ...accessories].map(item => {
                    const avail = item.hasWheelSizes && item.wheelSizes
                      ? item.wheelSizes.reduce((s, w) => s + Number(w.stock || 0), 0)
                      : Number(item.stock ?? 0);
                    const active = activeDemandsByItem.get(item.id);
                    const inRental = active?.total || 0;
                    const inMaint = Number(item.maintenanceStock || 0);
                    const totalFleet = avail + inRental + inMaint;
                    const hasNegative = avail < 0 || (item.wheelSizes || []).some(w => w.stock < 0);

                    return (
                      <tr key={item.id} className="hover:bg-brand-yellow/5">
                        <td className="p-3.5 font-black">
                          <div>{item.name}</div>
                          {item.hasWheelSizes && item.wheelSizes && (
                            <div className="flex flex-wrap gap-1 mt-1">
                              {item.wheelSizes.map(ws => {
                                const rentedWs = active?.byWheelSize[ws.size] || 0;
                                return (
                                  <span key={ws.size} className="text-[10px] bg-gray-100 px-1.5 py-0.5 rounded font-bold text-gray-600">
                                    Aro {ws.size}: {ws.stock} disp.{rentedWs > 0 ? ` (+${rentedWs} alq.)` : ''}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </td>
                        <td className="p-3.5 uppercase text-[10px] font-bold text-gray-500">
                          {item.itemType === 'bike' ? 'Bicicleta' : 'Accesorio'}
                        </td>
                        <td className="p-3.5 text-center font-black text-sm">
                          {hasNegative ? (
                            <span className="text-red-600 flex items-center justify-center gap-1">
                              <AlertTriangle className="w-3.5 h-3.5" /> {avail}
                            </span>
                          ) : (
                            <span className="text-emerald-700">{avail}</span>
                          )}
                        </td>
                        <td className="p-3.5 text-center font-black text-blue-600 text-sm">
                          {inRental}
                        </td>
                        <td className="p-3.5 text-center font-black text-amber-600 text-sm">
                          <div>{inMaint}</div>
                          {getMaintenanceDiscrepancy(item).hasDiscrepancy && (
                            <Button
                              size="sm"
                              onClick={() => {
                                setReconcileModalItem(item);
                                setReconciliationReason('');
                                setReconciliationConfirm(false);
                                setReconciliationError('');
                                setReconciliationSuccess('');
                              }}
                              className="mt-1 h-6 px-2 text-[9px] bg-amber-500/20 text-amber-900 border border-amber-500/30 rounded-md font-bold hover:bg-amber-500/30 cursor-pointer"
                            >
                              Conciliar
                            </Button>
                          )}
                        </td>
                        <td className="p-3.5 text-center font-black text-brand-charcoal text-sm">
                          {totalFleet}
                        </td>
                        <td className="p-3.5">
                          {active && active.reservationCodes.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {active.reservationCodes.map(code => (
                                <span key={code} className="font-mono text-[10px] bg-blue-50 text-blue-700 border border-blue-200 px-1.5 py-0.5 rounded font-bold">
                                  {code}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-gray-400 text-[11px] flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> Sin retenciones
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* FULL-PAGE EDIT PANEL — replaces old dialog, no scrolling needed */}
      {modal.open && editItem && (
        <div className="fixed inset-0 z-50 flex items-stretch">
          {/* Backdrop */}
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={()=>{if (pendingImageUploads === 0 && !savingDraft) setModal({...modal,open:false});}} />

          {/* Panel */}
          <div className="relative mx-auto my-4 w-full max-w-5xl bg-brand-charcoal border border-white/10 rounded-2xl flex flex-col z-10 shadow-2xl overflow-hidden" style={{maxHeight:'calc(100vh - 32px)'}}>
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-white/5 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-brand-yellow rounded-xl text-brand-black">
                  {modal.mode==='add'?<Plus className="w-5 h-5"/>:<Edit className="w-5 h-5"/>}
                </div>
                <h2 className="text-xl font-black text-white">
                  {modal.mode==='add'?'Crear':'Editar'} {modal.type==='bike'?'Bicicleta':modal.type==='accessory'?'Accesorio':'Combinado'}
                </h2>
              </div>
              <Button variant="ghost" size="icon" disabled={pendingImageUploads > 0 || savingDraft} onClick={()=>setModal({...modal,open:false})} className="w-9 h-9 rounded-xl text-white/40 hover:text-white hover:bg-white/10">
                <X className="w-5 h-5"/>
              </Button>
            </div>

            {/* Body — two-column layout, fills available space */}
            <div className="flex-1 overflow-y-auto">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-0 h-full">
                {/* LEFT COLUMN — Identity */}
                <div className="p-6 space-y-5 border-b lg:border-b-0 lg:border-r border-white/5">
                  {/* Image preview */}
                  <div>
                    <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Imagen del producto</Label>
                    <div className="w-full h-40 bg-black/40 rounded-xl border border-dashed border-white/10 flex items-center justify-center overflow-hidden mt-2">
                      {editItem.imageUrl ? <img src={editItem.imageUrl} className="w-full h-full object-cover" alt="preview"/> : <ImageIcon className="w-10 h-10 text-white/10"/>}
                    </div>
                    <div className="flex gap-2 mt-2">
                      <Input placeholder="URL de imagen..." value={editItem.imageUrl||''} onChange={e=>setEditItem({...editItem,imageUrl:e.target.value})} className="bg-black/40 border-white/10 h-10 text-sm rounded-xl text-white flex-1"/>
                      <FileUploader onUploadingChange={trackImageUpload} onUpload={(url)=>setEditItem((current: typeof editItem)=>current ? {...current,imageUrl:url} : current)} folder="inventory" />
                    </div>
                  </div>

                  {/* Additional images */}
                  <div className="space-y-2">
                    <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider block">
                      Imágenes adicionales de la galería (URLs)
                    </Label>
                    {(() => {
                      const urls = editItem.additionalImageUrls || [];
                      return (
                        <div className="space-y-2">
                          {urls.map((url: string, index: number) => (
                            <div key={index} className="flex gap-2 items-center">
                              <Input
                                placeholder={`URL de imagen adicional #${index + 1}...`}
                                value={url}
                                onChange={e => {
                                  const updatedUrls = [...urls];
                                  updatedUrls[index] = e.target.value;
                                  setEditItem({ ...editItem, additionalImageUrls: updatedUrls });
                                }}
                                className="bg-black/40 border-white/10 h-10 text-xs rounded-xl text-white flex-1"
                              />
                              <FileUploader onUploadingChange={trackImageUpload} onUpload={(newUrl)=>{
                                setEditItem((current: typeof editItem) => {
                                  if (!current) return current;
                                  const updatedUrls = [...(current.additionalImageUrls || [])];
                                  if (index < updatedUrls.length) updatedUrls[index] = newUrl;
                                  return { ...current, additionalImageUrls: updatedUrls };
                                });
                              }} folder="inventory" />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                disabled={pendingImageUploads > 0}
                                onClick={() => {
                                  const updatedUrls = urls.filter((_: any, idx: number) => idx !== index);
                                  setEditItem({ ...editItem, additionalImageUrls: updatedUrls });
                                }}
                                className="h-9 w-9 rounded-xl text-red-400 hover:text-red-300 hover:bg-red-500/10 shrink-0 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          ))}
                          <Button
                            type="button"
                            variant="outline"
                            disabled={pendingImageUploads > 0}
                            className="w-full h-9 rounded-xl border border-white/10 hover:border-brand-yellow hover:bg-brand-yellow/5 text-xs font-black uppercase text-white transition-colors cursor-pointer"
                            onClick={() => {
                              setEditItem({ ...editItem, additionalImageUrls: [...urls, ''] });
                            }}
                          >
                            + Agregar otra URL de imagen
                          </Button>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Name */}
                  <div>
                    <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Nombre</Label>
                    <Input value={editItem.name} onChange={e=>setEditItem({...editItem,name:e.target.value})} className="bg-black/40 border-white/10 h-12 font-black text-lg rounded-xl mt-1 text-white" placeholder={modal.type==='bike'?'Ej: Urbana':'Ej: Canasta metálica'} required/>
                  </div>
                  <div>
                    <Label htmlFor="inventory-product-name-en" className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Product name (English)</Label>
                    <Input id="inventory-product-name-en" value={editItem.nameEn || ''} onChange={e=>setEditItem((current: typeof editItem)=>current ? {...current,nameEn:e.target.value} : current)} className="bg-black/40 border-white/10 h-10 rounded-xl mt-1 text-white" placeholder="Optional English translation" />
                    <p className="mt-1 text-[10px] text-white/40">If empty, the Spanish name remains the fallback.</p>
                  </div>

                  {/* Category Selection */}
                  {editItem && (
                    <div>
                      <div className="flex justify-between items-center mb-1">
                        <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">{modal.type === 'accessory' ? 'Categoría de Accesorio' : 'Categoría de Alquiler'}</Label>
                        <button 
                          type="button" 
                          onClick={() => {
                            const newCat = prompt(modal.type === 'accessory' ? 'Ingrese el nombre de la nueva categoría de accesorio:' : 'Ingrese el nombre de la nueva categoría de alquiler (ej. Urbana, Montañera):');
                            if (newCat && newCat.trim()) {
                              const trimmed = newCat.trim();
                              const saveCategory = modal.type === 'accessory' ? addAccessoryCategory(trimmed) : addBikeCategory(trimmed);
                              saveCategory.then(() => setEditItem({ ...editItem, category: trimmed }))
                                .catch((err) => alert(`No se pudo guardar la categoría: ${err.message || err}`));
                            }
                          }}
                          className="text-[9px] font-black uppercase text-brand-yellow hover:underline cursor-pointer"
                        >
                          + Crear Categoría
                        </button>
                      </div>
                      <Select 
                        value={editItem.category || ''} 
                        onValueChange={(val) => setEditItem({ ...editItem, category: val })}
                      >
                        <SelectTrigger className="h-12 bg-black/40 border-white/10 rounded-xl text-white">
                          <SelectValue placeholder="Seleccione una categoría" />
                        </SelectTrigger>
                        <SelectContent className="bg-brand-charcoal border-white/10 text-white">
                          {(modal.type === 'accessory' ? availableAccessoryCategories : availableBikeCategories).map((cat) => (
                            <SelectItem key={cat} value={cat} className="focus:bg-white/5 focus:text-white cursor-pointer">
                              {cat}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  {/* Description */}
                  <div>
                    <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Descripción</Label>
                    <Textarea value={editItem.description} onChange={e=>setEditItem({...editItem,description:e.target.value})} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={3}/>
                  </div>
                  <div>
                    <Label htmlFor="inventory-description-en" className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Description (English)</Label>
                    <Textarea id="inventory-description-en" value={editItem.descriptionEn || ''} onChange={e=>setEditItem((current: typeof editItem)=>current ? {...current,descriptionEn:e.target.value} : current)} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={3} placeholder="Optional English translation" />
                  </div>
                  <div>
                    <Label htmlFor="inventory-details-es" className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Detalles adicionales</Label>
                    <Textarea id="inventory-details-es" value={editItem.details || ''} onChange={e=>setEditItem((current: typeof editItem)=>current ? {...current,details:e.target.value} : current)} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={2}/>
                  </div>
                  <div>
                    <Label htmlFor="inventory-details-en" className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Additional details (English)</Label>
                    <Textarea id="inventory-details-en" value={editItem.detailsEn || ''} onChange={e=>setEditItem((current: typeof editItem)=>current ? {...current,detailsEn:e.target.value} : current)} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={2} placeholder="Optional English translation" />
                  </div>

                  {/* Toggles */}
                  <div className="flex flex-wrap gap-5 bg-black/30 p-4 rounded-xl border border-white/5">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <Checkbox checked={editItem.active} onCheckedChange={v=>setEditItem({...editItem,active:Boolean(v)})} className="data-[state=checked]:bg-green-500 data-[state=checked]:border-green-500"/>
                      <span className="text-xs font-bold text-white/60">Activo</span>
                    </label>
                    {modal.type === 'accessory' && <>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox checked={editItem.rentalCatalog !== false} onCheckedChange={v=>setEditItem({...editItem,rentalCatalog:Boolean(v)})} className="data-[state=checked]:bg-brand-yellow data-[state=checked]:border-brand-yellow"/>
                        <span className="text-xs font-bold text-white/60">Habilitar como complemento</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox checked={Boolean(editItem.excludeFromRentalAddons)} onCheckedChange={v=>setEditItem({...editItem,excludeFromRentalAddons:Boolean(v)})} className="data-[state=checked]:bg-red-500 data-[state=checked]:border-red-500"/>
                        <span className="text-xs font-bold text-white/60">Excluir de complementos de alquiler</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox checked={Boolean(editItem.rentalAddonFree)} onCheckedChange={v=>setEditItem({...editItem,rentalAddonFree:Boolean(v)})} className="data-[state=checked]:bg-emerald-500 data-[state=checked]:border-emerald-500"/>
                        <span className="text-xs font-bold text-white/60">Ofrecer gratis (sin tarifa)</span>
                      </label>
                    </>}
                    <label className="flex items-center gap-2 cursor-pointer">
                      <Checkbox checked={Boolean(editItem.availableForRental)} onCheckedChange={v=>setEditItem({...editItem,availableForRental:Boolean(v)})} className="data-[state=checked]:bg-brand-yellow data-[state=checked]:border-brand-yellow"/>
                    <span className="text-xs font-bold text-white/60">{modal.type === 'accessory' ? 'Habilitar alquiler individual' : 'Disponible en catálogo de alquiler'}</span>
                    </label>
                  </div>
                  <p className="text-[11px] text-white/45">
                    Las dos modalidades pueden habilitarse por separado. Comparten las existencias físicas.
                  </p>
                </div>

                {/* RIGHT COLUMN — Stock / Components + Pricing */}
                <div className="p-6 space-y-5">
                  {/* BIKE: Wheel sizes */}
                  {modal.type === 'bike' && (
                    <div className="bg-white/5 p-4 rounded-xl border border-white/5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-black text-white uppercase tracking-wider flex items-center gap-2">
                          <Bike className="w-4 h-4 text-brand-yellow/60"/> Stock por Aro
                        </h4>
                        <Button type="button" onClick={addWheelSize} className="bg-brand-yellow text-brand-black font-black h-8 px-3 text-xs rounded-lg">
                          <Plus className="w-3 h-3 mr-1"/> Agregar Aro
                        </Button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {(editItem.wheelSizes||[]).map((ws:WheelSizeEntry, idx:number)=>(
                          <div key={idx} className="flex items-center gap-2 bg-black/40 p-3 rounded-xl border border-white/5">
                            <div className="flex-1">
                              <Label className="text-[9px] text-white/30 font-bold uppercase">Aro</Label>
                              <select aria-label={`Aro fila ${idx + 1}`} value={ws.size} onChange={e=>updateWS(idx,'size',e.target.value)} className="w-full bg-transparent border-0 border-b border-white/10 text-white font-black text-sm py-1 focus:outline-none">
                                {SUPPORTED_WHEEL_SIZES.map(o=><option key={o} value={o} className="bg-brand-charcoal">Aro {o}</option>)}
                                <option value="otro" className="bg-brand-charcoal">Otro</option>
                              </select>
                            </div>
                            <div className="w-20">
                              <Label className="text-[9px] text-white/30 font-bold uppercase">Stock</Label>
                              <Input type="number" min={0} aria-label={`Stock aro ${ws.size}`} value={toEditableNumber(ws.stock)} onChange={e=>updateWS(idx,'stock',e.target.value === '' ? '' : Number(e.target.value))} className="bg-transparent border-0 border-b border-white/10 h-8 font-black text-brand-yellow text-center text-lg p-0"/>
                            </div>
                            <Button type="button" variant="ghost" size="icon" aria-label={`Eliminar aro ${ws.size}`} className="text-red-400/40 hover:text-red-400 w-7 h-7 rounded-lg mt-3" onClick={()=>removeWheelSize(idx)}>
                              <X className="w-3 h-3"/>
                            </Button>
                          </div>
                        ))}
                      </div>
                      <div className="pt-2 border-t border-white/10 text-xs font-bold text-amber-300">En taller: {Number(editItem.maintenanceStock || 0)}. Se registra y se reincorpora desde Taller para conservar trazabilidad.</div>
                    </div>
                  )}

                  {/* ACCESSORY: Simple stock */}
                  {modal.type === 'accessory' && (
                    <div className="bg-white/5 p-4 rounded-xl border border-white/5 space-y-3">
                      <div>
                        <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Stock Disponible</Label>
                        <Input type="number" min={0} value={toEditableNumber(editItem.stock)} onChange={e=>setEditItem({...editItem,stock:e.target.value === '' ? '' : Number(e.target.value)})} className="bg-black/40 border-white/10 h-16 font-black text-4xl text-brand-yellow text-center rounded-xl mt-2"/>
                      </div>
                      <p className="text-xs font-bold text-amber-300">En taller/dañado: {Number(editItem.maintenanceStock || 0)}. La gestión se realiza desde Taller.</p>
                    </div>
                  )}

                  {/* COMBO: Components */}
                  {modal.type === 'combo' && (
                    <div className="bg-white/5 p-4 rounded-xl border border-white/5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-black text-white uppercase tracking-wider flex items-center gap-2">
                          <Layers className="w-4 h-4 text-brand-yellow/60"/> Componentes
                        </h4>
                        <Button type="button" onClick={addComponent} className="bg-brand-yellow text-brand-black font-black h-8 px-3 text-xs rounded-lg">
                          <Plus className="w-3 h-3 mr-1"/> Agregar
                        </Button>
                      </div>
                      {editItem.components.length === 0 && <p className="text-center py-4 text-white/20 text-xs font-bold">Agrega al menos un componente</p>}
                      {editItem.components.length > 0 && editItem.components.every((part: ComboComponent) =>
                        part.inventoryItemId && Number.isSafeInteger(part.quantity) && part.quantity > 0) && (() => {
                        const report = getComboAvailabilityDiagnostics({ inventory, combos, rentals, combo: editItem });
                        return <section aria-label="Vista previa de composición" className="rounded-lg bg-black/30 p-3 text-sm text-white/80">
                          <p className="font-bold">Consumo por alquiler</p>
                          <ul>{editItem.components.map((part: ComboComponent, index: number) =>
                            <li key={index}>{part.quantity} × {inventory.find(item => item.id === part.inventoryItemId)?.name || part.inventoryItemId}</li>)}</ul>
                          <p className="mt-2">Capacidad calculada actual: {report.available}</p>
                          {report.bottleneckReason && <p className="text-brand-yellow">{report.bottleneckReason}</p>}
                        </section>;
                      })()}
                      {editItem.components.map((comp:ComboComponent, idx:number) => {
                        const selectedItem = inventory.find(i=>i.id===comp.inventoryItemId);
                        const comboStore = String(('store' in editItem ? editItem.store : undefined) || 'all');
                        const componentCandidates = inventory.filter(item => {
                          return item.id === comp.inventoryItemId || validateComboComponentLink(comp.inventoryItemId, item, comboStore).valid;
                        });
                        return (
                          <div key={idx} data-testid={`combo-component-row-${idx + 1}`} className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-center gap-2 bg-black/40 p-3 rounded-xl border border-white/5 sm:grid-cols-[minmax(0,1fr)_6rem_auto_auto] sm:gap-3">
                            <select aria-label={`Producto existente para componente ${idx + 1}`} value={comp.inventoryItemId} onChange={e=>{
                              const item = inventory.find(i=>i.id===e.target.value);
                              updateComponent(idx, {inventoryItemId:e.target.value, requiresWheelSize: item?.hasWheelSizes||false});
                            }} className="col-span-full w-full min-w-0 bg-transparent border-0 border-b border-white/10 text-white font-bold text-sm py-1 focus:outline-none sm:col-span-1">
                              <option value="" className="bg-brand-charcoal text-white/40">Seleccionar producto existente...</option>
                              {componentCandidates.map(i=><option key={i.id} value={i.id} className="bg-brand-charcoal">{i.name} · {i.itemType==='bike'?'Bicicleta':'Accesorio'} · {i.store || 'Sucursal general'}</option>)}
                            </select>
                            <label className="w-full min-w-0 space-y-1">
                              <span className="block text-center text-[9px] font-black text-white/55 uppercase">Unidades por combo</span>
                              <Input aria-label={`Cantidad componente ${idx + 1}`} type="number" min={1} value={toEditableNumber(comp.quantity)} onChange={e=>updateComponent(idx,{quantity:e.target.value === '' ? '' as any : Number(e.target.value)})} className="h-10 w-full min-w-0 rounded-xl border-white/10 bg-black/20 px-2 text-center font-black text-brand-yellow" />
                            </label>
                            {selectedItem && <p className="col-span-full text-xs text-white/70">
                              Existencias registradas: {selectedItem.hasWheelSizes
                                ? (selectedItem.wheelSizes || []).reduce((sum, wheel) => sum + Number(wheel.stock || 0), 0)
                                : Number(selectedItem.stock || 0)}. Cada alquiler utiliza {comp.quantity || '—'}.
                            </p>}
                            {selectedItem?.hasWheelSizes && <span className="min-w-0 text-xs text-brand-yellow">
                              Aros del producto: {selectedItem.wheelSizes?.map(wheel => wheel.size).join(', ') || 'sin configurar'}. Se elige al alquilar.
                            </span>}
                            <Button type="button" variant="ghost" aria-label={`Quitar ${selectedItem?.name || 'componente'}`} title={editItem.components.length <= 1 ? 'Un combo debe conservar al menos un componente' : 'Quitar componente'} disabled={editItem.components.length <= 1} className="h-9 min-w-9 gap-1.5 whitespace-nowrap rounded-lg px-2 text-red-200 hover:bg-red-500/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-30" onClick={()=>removeComponent(idx)}>
                              <Trash2 className="h-4 w-4"/><span className="hidden text-[10px] font-black sm:inline">Quitar</span>
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Pricing */}
                  <PriceFields editItem={editItem} setEditItem={setEditItem} />
                  {draftNotice && <p role="status" className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm font-semibold text-emerald-200">{draftNotice}</p>}
                </div>
              </div>
            </div>

            {/* Footer — always visible */}
            <div className="flex gap-3 px-6 py-4 border-t border-white/5 shrink-0 bg-black/20">
              <Button type="button" variant="ghost" disabled={pendingImageUploads > 0 || savingDraft} onClick={()=>setModal({...modal,open:false})} className="flex-1 h-12 text-white/40 font-bold rounded-xl hover:bg-white/5 border border-white/5">Cancelar</Button>
              <Button type="button" disabled={pendingImageUploads > 0 || savingDraft} onClick={handleSave} className="flex-1 h-12 bg-brand-yellow text-brand-black font-black rounded-xl hover:bg-brand-yellow/90 disabled:opacity-50 text-base">{savingDraft ? 'Guardando...' : pendingImageUploads > 0 ? 'Esperando imágenes...' : 'Guardar'}</Button>
            </div>
          </div>
        </div>
      )}

      <InventoryDraftConflictDialog
        open={Boolean(draftConflict)}
        itemName={String(editItem?.name || 'Producto de inventario')}
        conflicts={draftConflict?.conflicts || []}
        busy={draftConflictBusy}
        error={draftConflictError}
        onOpenChange={open => { if (!open) { setDraftConflict(null); setDraftConflictError(''); } }}
        onUseServerValues={useServerInventoryValues}
        onApplyManualDelta={applyManualInventoryDelta}
      />

      {stockManagerCombo && (() => {
        const getReport = (wheelSize?: string) => getComboAvailabilityReport(stockManagerCombo.id, wheelSize,
          stockWindow.date || undefined, stockWindow.time, stockWindow.duration);
        const comboReport = getReport();
        const wheelOptions = [...new Set(stockManagerCombo.components.flatMap(component =>
          inventory.find(item => item.id === component.inventoryItemId)?.wheelSizes?.map(wheel => wheel.size) ?? []))];
        return (
          <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm">
            <div role="dialog" aria-modal="true" aria-labelledby="combo-stock-title" className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-brand-yellow/25 bg-brand-charcoal p-5 shadow-2xl sm:p-7">
              <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-brand-yellow">Inventario físico compartido</p>
                  <h2 id="combo-stock-title" className="mt-1 text-2xl font-black text-white">Gestionar stock · {stockManagerCombo.name}</h2>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <p className="text-sm text-white/60">
                      Disponibilidad calculada: <strong className="text-brand-yellow">{comboReport.available}</strong> combinado(s).
                    </p>
                    {comboReport.bottleneckReason && (
                      <Badge className="bg-amber-500/20 text-amber-200 border-amber-500/40 text-[10px] font-bold">
                        Cuello de botella: {comboReport.bottleneckReason}
                      </Badge>
                    )}
                  </div>
                </div>
                <Button type="button" variant="ghost" size="icon" onClick={()=>setStockManagerCombo(null)} aria-label="Cerrar"><X className="h-5 w-5"/></Button>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="text-xs text-white/70">Fecha<Input type="date" value={stockWindow.date} onChange={e => setStockWindow({ ...stockWindow, date: e.target.value })} /></label>
                <label className="text-xs text-white/70">Hora<Input type="time" value={stockWindow.time} onChange={e => setStockWindow({ ...stockWindow, time: e.target.value })} /></label>
                <label className="text-xs text-white/70">Duración<select className="block w-full rounded border bg-brand-charcoal p-2" value={stockWindow.duration} onChange={e => setStockWindow({ ...stockWindow, duration: e.target.value })}>
                  {[1, 2, 3, 4, 8, 24].map(hours => <option key={hours} value={`${hours} ${hours === 1 ? 'hora' : 'horas'}`}>{hours} h</option>)}
                </select></label>
              </div>
              {wheelOptions.length > 0 && <ul className="mt-3 space-y-1 text-xs text-white/80" aria-label="Capacidad por aro">
                {wheelOptions.map(size => {
                  const report = getReport(size);
                  return <li key={size}>Aro {size}: <strong>{report.available}</strong> · {report.bottleneckReason}</li>;
                })}
              </ul>}
              <div className="mt-5 space-y-4">
                {stockManagerCombo.components.map((component, index) => {
                  const exactItem = inventory.find(candidate => candidate.id === component.inventoryItemId);
                  const lookup = findComboComponentItem(component.inventoryItemId, inventory);
                  const item = exactItem || lookup.item;
                  const isAlias = lookup.isAliasMatch && !exactItem;
                  const diag = comboReport.components.find((d: any) => d.inventoryItemId === component.inventoryItemId);

                  if (!item) {
                    return (
                      <div key={component.inventoryItemId} role="alert" className="rounded-xl bg-red-500/10 p-4 text-sm text-red-200 border border-red-500/20 space-y-3">
                        <div>
                          <p className="font-bold">Falta inventario para el componente: {component.inventoryItemId}</p>
                          <p className="text-xs text-red-200 mt-1">No hay una referencia válida al producto. Desde el editor puedes seleccionar un producto existente del mismo tipo y sucursal, con stock físico disponible. No se creará ni vinculará nada automáticamente.</p>
                        </div>
                        <Button type="button" size="sm" onClick={() => { setStockManagerCombo(null); openEdit(stockManagerCombo, 'combo'); }} className="bg-brand-yellow font-black text-brand-black hover:bg-white">
                          Seleccionar producto existente
                        </Button>
                      </div>
                    );
                  }

                  const rented = activeDemandsByItem.get(item.id);
                  const sizes = item.hasWheelSizes ? item.wheelSizes || [] : [{ size: '', stock: Number(item.stock || 0), maintenanceStock: Number(item.maintenanceStock || 0) }];
                  const available = item.hasWheelSizes ? sizes.reduce((sum, wheel) => sum + Number(wheel.stock || 0), 0) : Number(item.stock || 0);
                  const capacity = Math.floor(available / Math.max(1, component.quantity));
                  const limits = diag?.isBottleneck || capacity <= comboReport.available;

                  return (
                    <section key={`${component.inventoryItemId}-${index}`} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                      {isAlias && (
                        <div className="mb-3 rounded-xl bg-amber-500/15 p-3 text-xs text-amber-200 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <strong>Producto candidato sugerido:</strong> <em>"{item.name}"</em> (ID: <code className="bg-black/30 px-1 py-0.5 rounded">{item.id}</code>) coincide con la referencia antigua <code className="bg-black/30 px-1 py-0.5 rounded">{component.inventoryItemId}</code>. Aún no se cambió el componente.
                          </div>
                          <Button
                            size="sm"
                            onClick={async () => {
                              const linkValidation = validateComboComponentLink(component.inventoryItemId, item, stockManagerCombo.store);
                              if (!linkValidation.valid) {
                                setStockManagerError(`${linkValidation.reason} Actualiza la ficha y vuelve a revisar.`);
                                return;
                              }
                              try {
                                setStockManagerError('');
                                const updatedComps = stockManagerCombo.components.map((c, i) => i === index ? { ...c, inventoryItemId: item.id } : c);
                                await updateCombo(stockManagerCombo.id, { components: updatedComps }, { components: stockManagerCombo.components });
                                setStockManagerCombo({ ...stockManagerCombo, components: updatedComps });
                                setStockManagerNotice(`Se actualizó permanentemente la referencia del componente a "${item.name}" (${item.id}).`);
                              } catch (err: any) {
                                setStockManagerError(`Error al actualizar el componente: ${err?.message || err}`);
                              }
                            }}
                            disabled={!validateComboComponentLink(component.inventoryItemId, item, stockManagerCombo.store).valid}
                            className="bg-brand-yellow text-brand-black font-black text-xs h-8 hover:bg-brand-yellow/90 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Vincular producto existente · {item.name}
                          </Button>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="font-black text-white">{item.name}</h3>
                          <p className="text-xs text-white/55">Requerido por combinado: {component.quantity} unidad(es)</p>
                        </div>
                        <div className="flex items-center gap-2">
                          {limits && (
                            <Badge className="border-amber-300/30 bg-amber-300/10 text-amber-100">
                              Limita la capacidad ({capacity} combinados máx.)
                            </Badge>
                          )}
                          <Badge className="border-white/10 bg-white/5 text-white/70">
                            Capacidad: {capacity}
                          </Badge>
                        </div>
                      </div>
                      <p className={`mt-2 text-xs ${diag?.reasonCode && diag.reasonCode !== 'ok' ? 'text-amber-200' : 'text-emerald-200'}`}>
                        Disponible: {diag?.availableStock ?? available} · {diag?.reasonMessage || 'Referencia válida'}
                      </p>
                      <div className="mt-3 space-y-2">
                        {sizes.map(wheel => {
                          const size = wheel.size || undefined;
                          const key = `${item.id}::${size || ''}`;
                          const stock = Number(wheel.stock || 0);
                          const rentedCount = size ? Number(rented?.byWheelSize[size] || 0) : Number(rented?.total || 0);
                          const maintenance = Number(wheel.maintenanceStock || 0);
                          const total = stock + rentedCount + maintenance;
                          const sharedNames = combos.filter(other => other.id !== stockManagerCombo.id && other.active && other.availableForRental && other.components.some(part => part.inventoryItemId === item.id)).map(other => other.name);
                          return (
                            <div key={key} className="grid grid-cols-1 gap-3 rounded-xl bg-black/20 p-3 sm:grid-cols-[1fr_1fr_1fr_190px] sm:items-center">
                              <div className="text-sm font-bold text-white">
                                {size ? `Aro ${size}` : 'Stock general'}
                                <span className="block text-xs font-medium text-white/55">Disponible: {stock} · Alquilado: {rentedCount}</span>
                              </div>
                              <div className="text-xs text-white/65">En taller: {maintenance}</div>
                              <div className="text-xs font-bold text-brand-yellow">Total físico: {total}</div>
                              <div className="flex gap-2">
                                <Input aria-label={`Ajuste de stock ${item.name} ${size || ''}`} type="number" step="1" value={stockDeltas[key] || ''} onChange={event=>setStockDeltas(current=>({...current,[key]:event.target.value}))} placeholder="+ / − unidades" className="h-9 min-w-0 bg-black/30 text-white" />
                                <Button type="button" size="sm" disabled={stockSavingKey === key || !stockDeltas[key]} onClick={()=>handleStockAdjustment(item, stockDeltas[key], size)} className="h-9 bg-brand-yellow px-3 font-black text-brand-black">{stockSavingKey === key ? '…' : 'Aplicar'}</Button>
                              </div>
                              {sharedNames.length > 0 && <p className="sm:col-span-4 text-[11px] text-amber-200/80">También comparte stock con: {sharedNames.join(', ')}. Se pedirá confirmar cada ajuste.</p>}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
              {stockManagerError && <p role="alert" className="mt-4 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-sm font-bold text-red-200">{stockManagerError}</p>}
              {stockManagerNotice && <p role="status" className="mt-4 rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-3 text-sm font-bold text-emerald-100">{stockManagerNotice}</p>}
              <div className="mt-5 flex justify-end border-t border-white/10 pt-4"><Button type="button" variant="outline" onClick={()=>setStockManagerCombo(null)} className="border-white/20 text-white hover:bg-white/10">Cerrar</Button></div>
            </div>
          </div>
        );
      })()}

      {/* EXTRAORDINARY WORKSHOP RECONCILIATION MODAL */}
      {reconcileModalItem && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 backdrop-blur-md bg-black/70">
          <div className="bg-brand-charcoal border border-amber-500/30 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-5">
            <div className="flex justify-between items-start border-b border-white/10 pb-3">
              <div>
                <Badge className="bg-amber-500/20 text-amber-200 border-amber-500/40 text-[10px] font-black uppercase mb-1">
                  Auditoría extraordinaria
                </Badge>
                <h3 className="text-xl font-black text-white">Conciliación de taller</h3>
                <p className="text-white/60 text-xs mt-0.5">{reconcileModalItem.name} ({reconcileModalItem.id})</p>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setReconcileModalItem(null)} className="text-white/40 hover:text-white">
                <X className="w-5 h-5" />
              </Button>
            </div>

            <div className="rounded-2xl bg-black/30 p-4 border border-white/5 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 text-white/70">
                <div>Stock disponible registrado: <strong className="text-white font-mono">{reconcileModalItem.hasWheelSizes ? (reconcileModalItem.wheelSizes || []).reduce((s, w) => s + (w.stock || 0), 0) : reconcileModalItem.stock || 0}</strong></div>
                <div>Stock en taller registrado: <strong className="text-amber-300 font-mono">{reconcileModalItem.maintenanceStock || 0}</strong></div>
              </div>
              <p className="text-amber-200/90 bg-amber-500/10 p-3 rounded-xl border border-amber-500/20 leading-relaxed">
                <strong>Discrepancia detectada:</strong> El contador de taller no coincide con las órdenes BRIZ activas vinculadas a este artículo. Estos valores describen el registro del sistema y no determinan por sí solos cuántas unidades físicas existen.
              </p>
              <p className="text-emerald-200/90 bg-emerald-500/10 p-3 rounded-xl border border-emerald-500/20 leading-relaxed">
                <strong>Acción de conciliación:</strong> Se ajustará únicamente el contador de taller para que refleje las órdenes activas vinculadas. El stock disponible y las órdenes históricas no cambiarán. La operación quedará registrada con tu usuario y motivo.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <Label className="text-xs font-bold text-white mb-1.5 block">
                  Motivo obligatorio de la conciliación *
                </Label>
                <Textarea
                  value={reconciliationReason}
                  onChange={e => setReconciliationReason(e.target.value)}
                  placeholder="Describe el recuento físico realizado y la discrepancia observada para este artículo."
                  rows={3}
                  className="bg-black/30 border-white/10 text-white text-xs rounded-xl"
                />
              </div>

              <div className="flex items-start gap-2.5 pt-1">
                <Checkbox
                  id="reconcileConfirm"
                  checked={reconciliationConfirm}
                  onCheckedChange={v => setReconciliationConfirm(Boolean(v))}
                  className="mt-0.5 border-white/30 data-[state=checked]:bg-brand-yellow data-[state=checked]:text-brand-black"
                />
                <label htmlFor="reconcileConfirm" className="text-xs text-white/80 cursor-pointer font-medium leading-relaxed">
                  Confirmo que verifiqué físicamente este artículo y autorizo ajustar solo el contador de taller según sus órdenes activas vinculadas.
                </label>
              </div>
            </div>

            {reconciliationError && (
              <p className="text-xs font-bold text-red-300 bg-red-500/10 p-3 rounded-xl border border-red-500/20">
                {reconciliationError}
              </p>
            )}
            {reconciliationSuccess && (
              <p className="text-xs font-bold text-emerald-300 bg-emerald-500/10 p-3 rounded-xl border border-emerald-500/20">
                {reconciliationSuccess}
              </p>
            )}

            <div className="flex gap-3 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setReconcileModalItem(null)}
                className="flex-1 h-11 rounded-xl text-white/50 hover:text-white hover:bg-white/5 font-bold cursor-pointer"
              >
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={reconciliationLoading || reconciliationReason.trim().length < 10 || !reconciliationConfirm}
                onClick={async () => {
                  setReconciliationLoading(true);
                  setReconciliationError('');
                  setReconciliationSuccess('');
                  try {
                    const res = await reconcileMaintenanceDiscrepancy(reconcileModalItem.id, reconciliationReason.trim(), true);
                    setReconciliationSuccess(res.message || 'Conciliación completada exitosamente.');
                    setTimeout(() => {
                      setReconcileModalItem(null);
                    }, 1200);
                  } catch (err: any) {
                    setReconciliationError(err?.message || 'Error al ejecutar la conciliación.');
                  } finally {
                    setReconciliationLoading(false);
                  }
                }}
                className="flex-1 h-11 bg-brand-yellow text-brand-black font-black rounded-xl hover:bg-brand-yellow/90 cursor-pointer"
              >
                {reconciliationLoading ? 'Procesando…' : 'Ejecutar conciliación'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 backdrop-blur-md bg-black/60">
          <div className="bg-brand-charcoal border border-white/10 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-6">
            <div className="text-center space-y-2">
              <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
                <Trash2 className="w-8 h-8 text-red-500"/>
              </div>
              <h3 className="text-xl font-black text-white">¿Eliminar producto?</h3>
              <p className="text-white/40 text-sm font-medium">Estás por eliminar <span className="text-white font-bold">"{deleteConfirm.name}"</span>. Esta acción no se puede deshacer.</p>
            </div>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={()=>setDeleteConfirm(null)} className="flex-1 h-12 rounded-xl font-bold bg-white/5 text-white/50 hover:bg-white/10 hover:text-white">
                Cancelar
              </Button>
              <Button onClick={handleDelete} className="flex-1 h-12 rounded-xl font-bold bg-red-600 text-white hover:bg-red-500 shadow-lg shadow-red-600/20">
                Eliminar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* CATEGORY MANAGER DIALOG */}
      {categoryManagerOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 backdrop-blur-md bg-black/60">
          <div className="bg-brand-charcoal border border-white/10 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-5">
            <div className="flex justify-between items-center border-b border-white/10 pb-3">
              <h3 className="text-xl font-black text-white">Administrar Categorías de Alquiler</h3>
              <Button variant="ghost" size="icon" onClick={() => setCategoryManagerOpen(false)} className="w-8 h-8 rounded-lg text-white/40 hover:text-white hover:bg-white/10">
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* Add Category Form */}
            <div className="flex gap-2">
              <Input
                placeholder="Nueva categoría alquiler..."
                value={newCategoryName}
                onChange={e => setNewCategoryName(e.target.value)}
                className="bg-black/40 border-white/10 h-10 text-sm rounded-xl text-white flex-1 focus:ring-brand-yellow/50"
              />
              <Button
                onClick={async () => {
                  const trimmed = newCategoryName.trim();
                  if (!trimmed) return;
                  try {
                    await addBikeCategory(trimmed);
                    setNewCategoryName("");
                  } catch (err: any) {
                    alert('Error al agregar categoría: ' + (err.message || err));
                  }
                }}
                className="bg-brand-yellow text-brand-black hover:bg-brand-yellow/90 font-black rounded-xl h-10 px-4 text-xs"
              >
                + Agregar
              </Button>
            </div>

            {/* List of categories with Drag and Drop */}
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {bikeCategories.map((cat, idx) => {
                const isEditing = editingCat === cat;
                const isDragging = draggedIndex === idx;

                return (
                  <div 
                    key={cat}
                    draggable={!isEditing}
                    onDragStart={() => setDraggedIndex(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={async () => {
                      if (draggedIndex === null || draggedIndex === idx) return;
                      const list = [...bikeCategories];
                      const item = list[draggedIndex];
                      list.splice(draggedIndex, 1);
                      list.splice(idx, 0, item);
                      await reorderBikeCategories(list);
                      setDraggedIndex(null);
                    }}
                    onDragEnd={() => setDraggedIndex(null)}
                    className={`flex flex-wrap items-center justify-between bg-white/5 border rounded-xl p-2.5 transition-all ${
                      isDragging 
                        ? 'border-brand-yellow border-dashed bg-brand-yellow/5 opacity-50' 
                        : 'border-white/5 hover:bg-white/10'
                    }`}
                  >
                    {isEditing ? (
                      <div className="flex gap-2 items-center w-full">
                        <Input
                          value={editingVal}
                          onChange={e => setEditingVal(e.target.value)}
                          className="bg-white border-brand-charcoal/20 h-9 text-xs font-bold rounded-lg text-brand-charcoal flex-1 focus:ring-2 focus:ring-brand-yellow"
                          autoFocus
                          onKeyDown={async e => {
                            if (e.key === 'Enter') {
                              try {
                                await updateBikeCategory(cat, editingVal);
                                setEditingCat(null);
                              } catch (err: any) {
                                alert('Error al actualizar categoría: ' + (err.message || err));
                              }
                            }
                          }}
                        />
                        <Button
                          size="sm"
                          onClick={async () => {
                            try {
                              await updateBikeCategory(cat, editingVal);
                              setEditingCat(null);
                            } catch (err: any) {
                              alert('Error al actualizar categoría: ' + (err.message || err));
                            }
                          }}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg h-8 px-2.5 text-xs font-bold"
                        >
                          Guardar
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setEditingCat(null)}
                          className="text-white/40 hover:text-white hover:bg-white/5 rounded-lg h-8 px-2.5 text-xs"
                        >
                          X
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2.5 flex-1 min-w-0">
                          {/* Drag Handle */}
                          <div className="cursor-grab active:cursor-grabbing p-1 text-white/35 hover:text-white/60 transition-colors">
                            <GripVertical className="w-4 h-4" />
                          </div>
                          <span className="text-white text-sm font-bold truncate">{cat}</span>
                        </div>
                        <div className="flex gap-1 shrink-0">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setEditingEnglishCategory(editingEnglishCategory === cat ? null : cat);
                              setEnglishCategoryVal(categoryTranslations[cat] || '');
                            }}
                            className="h-7 rounded-lg px-2 text-[10px] font-black text-blue-300 hover:bg-blue-400/10"
                            aria-label={`Editar traducción inglesa de ${cat}`}
                          >EN</Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => {
                              setEditingCat(cat);
                              setEditingVal(cat);
                            }}
                            className="w-7 h-7 rounded-lg text-brand-yellow hover:bg-brand-yellow/10"
                            title="Editar nombre"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={async () => {
                              if (confirm(`¿Estás seguro de eliminar la categoría "${cat}"?\nEsto no afectará los productos existentes, pero ya no aparecerá en los filtros.`)) {
                                try {
                                  await deleteBikeCategory(cat);
                                } catch (err: any) {
                                  alert('Error al eliminar categoría: ' + (err.message || err));
                                }
                              }
                            }}
                            className="w-7 h-7 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-500/10"
                            title="Eliminar"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </>
                    )}
                    {editingEnglishCategory === cat && !isEditing && (
                      <div className="mt-2 flex w-full gap-2 border-t border-white/5 pt-2">
                        <Input value={englishCategoryVal} onChange={event => setEnglishCategoryVal(event.target.value)} placeholder="English category name" className="h-8 flex-1 rounded-lg border-white/10 bg-black/40 text-xs text-white" />
                        <Button type="button" size="sm" className="h-8 rounded-lg bg-emerald-600 px-3 text-xs text-white" onClick={async () => {
                          try { await updateCategoryTranslation(cat, englishCategoryVal); setEditingEnglishCategory(null); }
                          catch (error) { alert(error instanceof Error ? error.message : 'No se pudo guardar la traducción.'); }
                        }}>Guardar EN</Button>
                      </div>
                    )}
                  </div>
                );
              })}
              {bikeCategories.length === 0 && (
                <p className="text-center py-4 text-white/30 text-xs font-bold uppercase tracking-wider">No hay categorías agregadas</p>
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-white/5">
              <Button onClick={() => setCategoryManagerOpen(false)} className="bg-white/5 border border-white/5 text-white/80 hover:bg-white/10 rounded-xl h-11 px-5 font-bold text-xs">
                Cerrar
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
