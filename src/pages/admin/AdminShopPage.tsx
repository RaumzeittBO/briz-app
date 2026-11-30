import { useMemo, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Search, Plus, Edit, Trash2, Image as ImageIcon, Bike, Wrench, X, Settings, GripVertical } from 'lucide-react';
import { useStore } from '@/context/StoreContext';
import type { InventoryItem, WheelSizeEntry } from '@/context/StoreContext';

import { FileUploader } from '@/components/ui/file-uploader';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { InventoryDraftConflictError, createInventoryDraftPatch, getInventoryContentFieldsToClear, rebaseInventoryDraftAfterConflict, type WheelSizeDraftConflict } from '@/lib/inventoryDraft';
import { InventoryDraftConflictDialog } from '@/components/admin/InventoryDraftConflictDialog';

const WHEEL_OPTIONS = ['12','16','20','24','26','27','28','29'];
type EditableWheelSize = Omit<WheelSizeEntry, 'stock'> & { stock: number | '' };
type ShopDraft = Omit<InventoryItem, 'stock' | 'salePrice' | 'wheelSizes'> & Record<string, unknown> & {
  stock?: number | '';
  salePrice?: number | '';
  wheelSizes?: EditableWheelSize[];
};

function defaultShopBike(): InventoryItem {
  return {
    id: `shop_bike_${Date.now()}_${Math.random().toString(36).slice(2,7)}`,
    itemType: 'bike',
    name: '',
    description: '',
    imageUrl: '',
    additionalImageUrls: [],
    active: true,
    availableForRental: false,
    availableForSale: true,
    hasWheelSizes: true,
    wheelSizes: [{ size: '26', stock: 0 }],
    salePrice: 0,
    pricePerHour: 0, priceFrom5thHour: 0, pricePerDay: 0, pricePerWeek: 0, pricePerMonth: 0,
    price1Hour: 0, price2Hours: 0, price3Hours: 0, price4Hours: 0, price8Hours: 0, price24Hours: 0, price1Week: 0, price1Month: 0
  };
}

function defaultShopAccessory(): InventoryItem {
  return {
    id: `shop_acc_${Date.now()}_${Math.random().toString(36).slice(2,7)}`,
    itemType: 'accessory',
    name: '',
    description: '',
    imageUrl: '',
    additionalImageUrls: [],
    active: true,
    availableForRental: false,
    availableForSale: true,
    hasWheelSizes: false,
    stock: 0,
    salePrice: 0,
    pricePerHour: 0, priceFrom5thHour: 0, pricePerDay: 0, pricePerWeek: 0, pricePerMonth: 0,
    price1Hour: 0, price2Hours: 0, price3Hours: 0, price4Hours: 0, price8Hours: 0, price24Hours: 0, price1Week: 0, price1Month: 0
  };
}

const toEditableNumber = (value: unknown) => value === '' || value === undefined || value === null ? '' : Number(value);
const toStoredNumber = (value: unknown, fallback = 0) => value === '' || value === undefined || value === null ? fallback : Number(value);

function normalizeInventoryDraft(draft: any) {
  const numericKeys = [
    'stock',
    'salePrice',
  ];

  const normalized = { ...draft };
  numericKeys.forEach(key => {
    if (key in normalized) normalized[key] = toStoredNumber(normalized[key], 0);
  });
  if (Array.isArray(normalized.wheelSizes)) {
    normalized.wheelSizes = normalized.wheelSizes.map((ws: WheelSizeEntry) => ({
      ...ws,
      stock: toStoredNumber((ws as any).stock, 0),
    }));
  }
  return normalized;
}

export default function AdminShopPage() {
  const { 
    inventory, addInventoryItem, updateInventoryItem, getInventoryItem, deleteInventoryItem, adjustInventoryStock,
    shopCategories, addShopCategory, deleteShopCategory, updateShopCategory, reorderShopCategories,
    categoryTranslations, updateCategoryTranslation
  } = useStore();

  const [tab, setTab] = useState('bikes');
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState<{open:boolean; mode:'add'|'edit'; type:'bike'|'accessory'}>({open:false,mode:'add',type:'bike'});
  const [editItem, setEditItem] = useState<ShopDraft | null>(null);
  const [editBaseline, setEditBaseline] = useState<ShopDraft | null>(null);
  const [pendingImageUploads, setPendingImageUploads] = useState(0);
  const [savingDraft, setSavingDraft] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [draftConflict, setDraftConflict] = useState<InventoryDraftConflictError | null>(null);
  const [draftConflictBusy, setDraftConflictBusy] = useState(false);
  const [draftConflictError, setDraftConflictError] = useState('');
  const [draftNotice, setDraftNotice] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<{id:string; name:string} | null>(null);

  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<string | null>(null);
  const [editingVal, setEditingVal] = useState("");
  const [editingEnglishCategory, setEditingEnglishCategory] = useState<string | null>(null);
  const [englishCategoryVal, setEnglishCategoryVal] = useState("");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  const bikes = inventory.filter(i => i.itemType === 'bike' && i.availableForSale);
  const accessories = inventory.filter(i => i.itemType === 'accessory' && i.availableForSale);
  const q = search.toLowerCase();
  const filteredBikes = bikes.filter(b => b.name.toLowerCase().includes(q));
  const filteredAccessories = accessories.filter(a => a.name.toLowerCase().includes(q));

  const availableShopCategories = useMemo(() => {
    const list = [...shopCategories];
    inventory.forEach(item => {
      if (item.availableForSale && item.category && !list.includes(item.category)) {
        list.push(item.category);
      }
    });
    return list.filter(cat => cat.trim());
  }, [shopCategories, inventory]);

  const openAdd = (type: 'bike'|'accessory') => {
    setEditItem((type==='bike'?defaultShopBike():defaultShopAccessory()) as ShopDraft);
    setEditBaseline(null);
    setPendingImageUploads(0);
    setSaveError('');
    setDraftConflict(null);
    setDraftConflictError('');
    setDraftNotice('');
    setModal({open:true,mode:'add',type});
  };
  const openEdit = (item: any, type: 'bike'|'accessory') => {
    const snapshot = JSON.parse(JSON.stringify(item)) as ShopDraft;
    setEditItem(snapshot);
    setEditBaseline(snapshot);
    setPendingImageUploads(0);
    setSaveError('');
    setDraftConflict(null);
    setDraftConflictError('');
    setDraftNotice('');
    setModal({open:true,mode:'edit',type});
  };

  const updateDraft = (updates: Partial<ShopDraft>) => {
    setEditItem(current => current ? { ...current, ...updates } : current);
  };

  const trackImageUpload = (uploading: boolean) => {
    setPendingImageUploads(current => Math.max(0, current + (uploading ? 1 : -1)));
  };

  const closeEditor = () => {
    if (pendingImageUploads > 0 || savingDraft) return;
    setModal({open:false,mode:'add',type:'bike'});
    setEditItem(null);
    setEditBaseline(null);
    setSaveError('');
    setDraftConflict(null);
    setDraftConflictError('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editItem || pendingImageUploads > 0 || savingDraft) return;
    setSaveError('');
    setDraftConflictError('');
    setDraftNotice('');
    setSavingDraft(true);
    try {
      if (modal.mode === 'add') {
        const normalized = normalizeInventoryDraft(editItem);
        await addInventoryItem(normalized);
      } else {
        if (!editBaseline) throw new Error('No hay una versión base para validar este producto. Cierra y vuelve a abrirlo.');
        const draftPatch = createInventoryDraftPatch(editBaseline, editItem);
        const normalizedDraft = normalizeInventoryDraft({ ...editBaseline, ...draftPatch });
        const patch = Object.fromEntries(Object.keys(draftPatch).map(key => [key, normalizedDraft[key]]));
        const fieldsToClear = getInventoryContentFieldsToClear(editBaseline, editItem);
        if (fieldsToClear.length > 0 && !window.confirm(
          `Vas a eliminar contenido existente (${fieldsToClear.join(', ')}). ¿Confirmas que deseas borrar estos campos?`,
        )) return;
        if (Object.keys(patch).length > 0) {
          await updateInventoryItem(editItem.id, patch as Partial<InventoryItem>, editBaseline as Partial<InventoryItem>);
        }
      }
      setModal({open:false,mode:'add',type:'bike'});
      setEditItem(null);
      setEditBaseline(null);
    } catch (err) {
      if (err instanceof InventoryDraftConflictError) {
        setDraftConflict(err);
      } else {
        setSaveError(`Error al guardar producto: ${err instanceof Error ? err.message : String(err)}`);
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
      setEditItem(rebaseInventoryDraftAfterConflict(editBaseline, editItem, current as ShopDraft, draftConflict.conflicts));
      setEditBaseline(current as ShopDraft);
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
      const rebased = rebaseInventoryDraftAfterConflict(editBaseline, editItem, current as ShopDraft, draftConflict.conflicts);
      setEditItem(rebased);
      setEditBaseline(current as ShopDraft);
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

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    try {
      await deleteInventoryItem(deleteConfirm.id);
      setDeleteConfirm(null);
    } catch (err: any) {
      alert('Error al eliminar producto: ' + (err.message || err));
    }
  };



  const addWheelSize = () => {
    setEditItem(current => current ? {
      ...current,
      wheelSizes: [...(current.wheelSizes || []), { size: '26', stock: 0 }],
    } : current);
  };

  const updateWheelSize = (idx: number, field: keyof WheelSizeEntry, value: string|number) => {
    setEditItem(current => {
      if (!current) return current;
      const list = [...(current.wheelSizes || [])];
      list[idx] = { ...list[idx], [field]: value };
      return { ...current, wheelSizes: list };
    });
  };

  const removeWheelSize = (idx: number) => {
    setEditItem(current => {
      if (!current) return current;
      const list = [...(current.wheelSizes || [])];
      list.splice(idx, 1);
      return { ...current, wheelSizes: list };
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-brand-charcoal tracking-tight">Inventario de Tienda</h1>
          <p className="text-xs text-brand-charcoal/50 font-bold uppercase tracking-widest mt-1">Administra los productos de venta al público</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button 
            onClick={() => setCategoryManagerOpen(true)}
            className="bg-white border border-brand-yellow/30 text-brand-charcoal hover:bg-brand-yellow font-black h-12 px-5 rounded-2xl shadow-sm transition-all flex items-center gap-2"
          >
            <Settings className="w-4 h-4 text-brand-charcoal/50" />
            <span>Categorías</span>
          </Button>
          <Button 
            onClick={() => openAdd('bike')} 
            className="bg-brand-yellow text-brand-black hover:bg-brand-yellow/90 font-black h-12 px-5 rounded-2xl shadow-md transition-all flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>+ Bicicleta</span>
          </Button>
          <Button 
            onClick={() => openAdd('accessory')} 
            className="bg-brand-yellow text-brand-black hover:bg-brand-yellow/90 font-black h-12 px-5 rounded-2xl shadow-md transition-all flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>+ Accesorio/Repuesto</span>
          </Button>
        </div>
      </div>

      {/* Search & Tabs */}
      <div className="bg-white/60 backdrop-blur-md border border-brand-yellow/15 p-4 rounded-3xl shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row gap-4 justify-between items-center">
          {/* Tabs */}
          <Tabs value={tab} onValueChange={setTab} className="w-full md:w-auto">
            <TabsList className="bg-[#FFF9E8] border border-brand-yellow/10 p-1 rounded-2xl">
              <TabsTrigger value="bikes" className="rounded-xl px-5 text-xs font-black uppercase tracking-wider data-[state=checked]:bg-brand-yellow data-[state=checked]:text-brand-black">
                <Bike className="w-4 h-4 mr-2" /> Bicicletas
              </TabsTrigger>
              <TabsTrigger value="accessories" className="rounded-xl px-5 text-xs font-black uppercase tracking-wider data-[state=checked]:bg-brand-yellow data-[state=checked]:text-brand-black">
                <Wrench className="w-4 h-4 mr-2" /> Accesorios y Repuestos
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {/* Search bar */}
          <div className="relative w-full md:w-72">
            <Search className="absolute left-3.5 top-3.5 h-4.5 w-4.5 text-brand-charcoal/30" />
            <Input
              placeholder="Buscar por nombre..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-10 h-12 rounded-2xl bg-white border-brand-yellow/20 text-brand-charcoal placeholder-brand-charcoal/35 font-bold focus:ring-brand-yellow"
            />
          </div>
        </div>

        {/* Content lists */}
        <Tabs value={tab} className="w-full">
          <TabsContent value="bikes" className="mt-0 focus-visible:outline-none focus-visible:ring-0">
            <div className="overflow-x-auto rounded-2xl border border-brand-yellow/10 bg-white">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-brand-yellow/10 bg-[#FFF9E8]/50 text-[10px] font-black uppercase tracking-widest text-brand-charcoal/45">
                    <th className="p-4">Imagen</th>
                    <th className="p-4">Nombre / Categoría</th>
                    <th className="p-4">Stock por Aro</th>
                    <th className="p-4">Precio Venta (Bs.)</th>
                    <th className="p-4">Estado</th>
                    <th className="p-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-brand-yellow/5">
                  {filteredBikes.map(bike => {
                    return (
                      <tr key={bike.id} className="hover:bg-[#FFF9E8]/20 transition-colors">
                        <td className="p-4">
                          {bike.imageUrl ? (
                            <img src={bike.imageUrl} alt={bike.name} className="h-12 w-12 rounded-xl object-cover border border-brand-yellow/10" />
                          ) : (
                            <div className="h-12 w-12 rounded-xl bg-brand-yellow/5 border border-brand-yellow/10 flex items-center justify-center text-brand-charcoal/20">
                              <ImageIcon className="w-5 h-5" />
                            </div>
                          )}
                        </td>
                        <td className="p-4">
                          <p className="font-black text-brand-charcoal text-sm leading-tight">{bike.name}</p>
                          <Badge className="bg-brand-yellow/10 text-brand-charcoal hover:bg-brand-yellow/15 border-0 text-[10px] font-bold px-2 py-0.5 mt-1.5 uppercase">
                            {bike.category || 'Sin Categoría'}
                          </Badge>
                        </td>
                        <td className="p-4">
                          <div className="flex flex-wrap gap-1.5 max-w-xs">
                            {(bike.wheelSizes || []).map((ws, i) => (
                              <Badge key={i} className="bg-brand-charcoal/5 text-brand-charcoal border border-brand-charcoal/10 hover:bg-brand-charcoal/10 text-[10px] font-bold px-2 py-0.5 rounded-lg">
                                Aro {ws.size}: <span className="font-black text-brand-charcoal ml-1">{ws.stock} u.</span>
                              </Badge>
                            ))}
                            {(bike.wheelSizes || []).length === 0 && <span className="text-brand-charcoal/30">Sin stock</span>}
                          </div>
                        </td>
                        <td className="p-4 font-black text-brand-charcoal text-sm">
                          Bs. {bike.salePrice || 0}
                        </td>
                        <td className="p-4">
                          {bike.active ? (
                            <Badge className="bg-emerald-100 text-emerald-800 border-0 font-bold">Activo</Badge>
                          ) : (
                            <Badge className="bg-red-100 text-red-800 border-0 font-bold">Inactivo</Badge>
                          )}
                        </td>
                        <td className="p-4 text-right">
                          <div className="flex justify-end gap-1.5">
                            <Button variant="ghost" size="icon" aria-label={`Editar ${bike.name}`} onClick={() => openEdit(bike, 'bike')} className="w-8 h-8 rounded-xl text-brand-charcoal/60 hover:bg-brand-yellow/15 hover:text-brand-charcoal">
                              <Edit className="w-4 h-4" />
                            </Button>
                            <Button variant="ghost" size="icon" onClick={() => setDeleteConfirm({id: bike.id, name: bike.name})} className="w-8 h-8 rounded-xl text-red-500 hover:bg-red-50 hover:text-red-600">
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredBikes.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-brand-charcoal/35 font-bold uppercase tracking-wider">No se encontraron bicicletas para venta</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </TabsContent>

          <TabsContent value="accessories" className="mt-0 focus-visible:outline-none focus-visible:ring-0">
            <div className="overflow-x-auto rounded-2xl border border-brand-yellow/10 bg-white">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-brand-yellow/10 bg-[#FFF9E8]/50 text-[10px] font-black uppercase tracking-widest text-brand-charcoal/45">
                    <th className="p-4">Imagen</th>
                    <th className="p-4">Nombre / Categoría</th>
                    <th className="p-4">Stock</th>
                    <th className="p-4">Precio Venta (Bs.)</th>
                    <th className="p-4">Estado</th>
                    <th className="p-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-brand-yellow/5">
                  {filteredAccessories.map(acc => (
                    <tr key={acc.id} className="hover:bg-[#FFF9E8]/20 transition-colors">
                      <td className="p-4">
                        {acc.imageUrl ? (
                          <img src={acc.imageUrl} alt={acc.name} className="h-12 w-12 rounded-xl object-cover border border-brand-yellow/10" />
                        ) : (
                          <div className="h-12 w-12 rounded-xl bg-brand-yellow/5 border border-brand-yellow/10 flex items-center justify-center text-brand-charcoal/20">
                            <ImageIcon className="w-5 h-5" />
                          </div>
                        )}
                      </td>
                      <td className="p-4">
                        <p className="font-black text-brand-charcoal text-sm leading-tight">{acc.name}</p>
                        <Badge className="bg-brand-yellow/10 text-brand-charcoal hover:bg-brand-yellow/15 border-0 text-[10px] font-bold px-2 py-0.5 mt-1.5 uppercase">
                          {acc.category || 'Sin Categoría'}
                        </Badge>
                      </td>
                      <td className="p-4">
                        <span className={`font-black text-sm ${acc.stock && acc.stock > 0 ? 'text-brand-charcoal' : 'text-red-500'}`}>
                          {acc.stock || 0} u.
                        </span>
                      </td>
                      <td className="p-4 font-black text-brand-charcoal text-sm">
                        Bs. {acc.salePrice || 0}
                      </td>
                      <td className="p-4">
                        {acc.active ? (
                          <Badge className="bg-emerald-100 text-emerald-800 border-0 font-bold">Activo</Badge>
                        ) : (
                          <Badge className="bg-red-100 text-red-800 border-0 font-bold">Inactivo</Badge>
                        )}
                      </td>
                      <td className="p-4 text-right">
                        <div className="flex justify-end gap-1.5">
                          <Button variant="ghost" size="icon" aria-label={`Editar ${acc.name}`} onClick={() => openEdit(acc, 'accessory')} className="w-8 h-8 rounded-xl text-brand-charcoal/60 hover:bg-brand-yellow/15 hover:text-brand-charcoal">
                            <Edit className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" onClick={() => setDeleteConfirm({id: acc.id, name: acc.name})} className="w-8 h-8 rounded-xl text-red-500 hover:bg-red-50 hover:text-red-600">
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredAccessories.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-brand-charcoal/35 font-bold uppercase tracking-wider">No se encontraron accesorios o repuestos para venta</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* ADD / EDIT MODAL */}
      {modal.open && editItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md bg-black/60 overflow-y-auto animate-fade-in">
          <form onSubmit={handleSave} className="bg-brand-charcoal border border-white/10 rounded-3xl max-w-4xl w-full shadow-2xl overflow-hidden my-8">
            {/* Modal Header */}
            <div className="p-6 border-b border-white/10 flex justify-between items-center bg-black/15">
              <div>
                <h3 className="text-xl font-black text-white">
                  {modal.mode === 'add' ? 'Nuevo Producto de Tienda' : 'Editar Producto de Tienda'}
                </h3>
                <p className="text-[10px] text-white/40 font-bold uppercase tracking-widest mt-1">
                  {modal.type === 'bike' ? 'Bicicleta para venta' : 'Accesorio o repuesto para venta'}
                </p>
              </div>
              <Button type="button" variant="ghost" size="icon" disabled={pendingImageUploads > 0 || savingDraft} onClick={closeEditor} className="w-8 h-8 rounded-lg text-white/40 hover:text-white hover:bg-white/10">
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* Modal Body */}
            <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-white/10 max-h-[70vh] overflow-y-auto custom-scrollbar">
              {/* LEFT COLUMN — Basic Info */}
              <div className="p-6 space-y-4">
                <div>
                  <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Nombre del Producto</Label>
                  <Input value={editItem.name} onChange={e=>updateDraft({ name: e.target.value })} className="bg-black/40 border-white/10 h-12 font-black text-lg rounded-xl mt-1 text-white" placeholder={modal.type==='bike'?'Ej: Urbana Aro 26 Bridgestone':'Ej: Inflador bombín de pie'} required/>
                </div>
                <div>
                  <Label htmlFor="shop-product-name-en" className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Product name (English)</Label>
                  <Input id="shop-product-name-en" value={editItem.nameEn || ''} onChange={e=>updateDraft({ nameEn: e.target.value })} className="bg-black/40 border-white/10 h-10 rounded-xl mt-1 text-white" placeholder="Optional English translation" />
                  <p className="mt-1 text-[10px] text-white/40">If empty, the Spanish name remains the fallback.</p>
                </div>

                {/* Category Selection */}
                {editItem && (
                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Categoría de Tienda</Label>
                      <button 
                        type="button" 
                        onClick={() => {
                          const newCat = prompt('Ingrese el nombre de la nueva categoría de tienda (ej. Accesorios para ciclistas, Herramientas):');
                          if (newCat && newCat.trim()) {
                            const trimmed = newCat.trim();
                            addShopCategory(trimmed).catch((err) => console.warn('No se pudo guardar la categoría:', err));
                            updateDraft({ category: trimmed });
                          }
                        }}
                        className="text-xs font-black uppercase text-amber-800 hover:text-amber-950 hover:underline cursor-pointer"
                      >
                        + Crear Categoría
                      </button>
                    </div>
                    <Select 
                      value={editItem.category || ''} 
                      onValueChange={(val) => updateDraft({ category: val })}
                    >
                      <SelectTrigger className="h-12 bg-white border-brand-charcoal/20 rounded-xl text-brand-charcoal font-bold focus:ring-2 focus:ring-brand-yellow">
                        <SelectValue placeholder="Seleccione una categoría" />
                      </SelectTrigger>
                      <SelectContent className="bg-white border-brand-charcoal/15 text-brand-charcoal shadow-xl">
                        {availableShopCategories.map((cat) => (
                          <SelectItem key={cat} value={cat} className="focus:bg-brand-yellow/25 focus:text-brand-charcoal font-medium cursor-pointer">
                            {cat}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div>
                  <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Descripción</Label>
                  <Textarea value={editItem.description} onChange={e=>updateDraft({ description: e.target.value })} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={3}/>
                </div>
                <div>
                  <Label htmlFor="shop-description-en" className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Description (English)</Label>
                  <Textarea id="shop-description-en" value={editItem.descriptionEn || ''} onChange={e=>updateDraft({ descriptionEn: e.target.value })} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={3} placeholder="Optional English translation" />
                </div>

                <div>
                  <Label className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Detalles adicionales (Especificaciones)</Label>
                  <Textarea value={editItem.details} onChange={e=>updateDraft({ details: e.target.value })} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={2}/>
                </div>
                <div>
                  <Label htmlFor="shop-details-en" className="text-[10px] text-white/40 font-bold uppercase tracking-wider">Additional details (English)</Label>
                  <Textarea id="shop-details-en" value={editItem.detailsEn || ''} onChange={e=>updateDraft({ detailsEn: e.target.value })} className="bg-black/40 border-white/10 rounded-xl resize-none text-sm mt-1 text-white" rows={2} placeholder="Optional English translation" />
                </div>

                {/* Toggles */}
                <div className="flex flex-wrap gap-5 bg-black/30 p-4 rounded-xl border border-white/5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Checkbox checked={editItem.active} onCheckedChange={v=>updateDraft({ active: Boolean(v) })} className="data-[state=checked]:bg-green-500 data-[state=checked]:border-green-500"/>
                    <span className="text-xs font-bold text-white/60">Activo</span>
                  </label>
                </div>
              </div>

              {/* RIGHT COLUMN — Stock + Pricing */}
              <div className="p-6 space-y-5">
                {/* BIKE: Wheel sizes */}
                {modal.type === 'bike' && (
                  <div className="bg-[#FFF9E8] p-4 rounded-xl border border-brand-charcoal/15 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-black text-brand-charcoal uppercase tracking-wider flex items-center gap-2">
                        <Bike className="w-4 h-4 text-amber-700"/> Stock por Aro
                      </h4>
                      <Button type="button" onClick={addWheelSize} className="bg-brand-yellow text-brand-black font-black h-9 px-3 text-xs rounded-lg hover:bg-yellow-300">
                        <Plus className="w-3.5 h-3.5 mr-1"/> Agregar Aro
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {(editItem.wheelSizes||[]).map((ws:EditableWheelSize, idx:number)=>(
                        <div key={idx} className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-2 bg-white p-2 border border-brand-charcoal/15 rounded-xl shadow-xs sm:grid-cols-[minmax(8rem,1.25fr)_minmax(5rem,1fr)_2.5rem]">
                          <Select 
                            value={ws.size} 
                            onValueChange={(val)=>updateWheelSize(idx, 'size', val)}
                          >
                            <SelectTrigger aria-label={`Aro fila ${idx + 1}`} className="col-span-2 h-11 w-full min-w-0 bg-white border-brand-charcoal/30 rounded-lg px-3 text-sm font-bold text-brand-charcoal focus:ring-2 focus:ring-brand-yellow sm:col-span-1">
                              <SelectValue placeholder="Aro" />
                            </SelectTrigger>
                            <SelectContent className="bg-white border-brand-charcoal/15 text-brand-charcoal shadow-xl">
                              {WHEEL_OPTIONS.map(opt => (
                                <SelectItem key={opt} value={opt} className="focus:bg-brand-yellow/25 focus:text-brand-charcoal font-bold text-sm">{opt}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Input 
                            type="number" 
                            min={0}
                            aria-label={`Stock aro ${ws.size}`}
                            placeholder="Stock"
                            value={toEditableNumber(ws.stock)}
                            onChange={e=>updateWheelSize(idx, 'stock', e.target.value===''? '': Number(e.target.value))}
                            className="col-start-1 row-start-2 h-11 w-full min-w-0 bg-white border-brand-charcoal/30 rounded-lg text-sm font-bold text-brand-charcoal focus-visible:ring-2 focus-visible:ring-brand-yellow sm:col-start-auto sm:row-start-auto"
                          />
                          <Button 
                            type="button" 
                            variant="ghost" 
                            size="icon" 
                            aria-label={`Eliminar aro ${ws.size}`}
                            onClick={()=>removeWheelSize(idx)}
                            className="col-start-2 row-start-2 h-10 w-10 shrink-0 rounded-lg text-red-700 hover:text-red-800 hover:bg-red-100 focus-visible:ring-2 focus-visible:ring-red-500 sm:col-start-auto sm:row-start-auto"
                          >
                            <X className="w-4 h-4"/>
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* ACCESSORY: Plain Stock */}
                {modal.type === 'accessory' && (
                  <div className="bg-white/5 p-4 rounded-xl border border-white/5 space-y-3">
                    <h4 className="text-xs font-black text-white uppercase tracking-wider flex items-center gap-2">
                      <Wrench className="w-4 h-4 text-brand-yellow/60"/> Control de Inventario (Stock)
                    </h4>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-white/40 font-bold uppercase">Stock disponible</Label>
                      <Input
                        type="number"
                        min={0}
                        value={toEditableNumber(editItem.stock)}
                        onChange={e => updateDraft({ stock: e.target.value === '' ? '' : Number(e.target.value) })}
                        className="bg-black/40 border-white/10 h-11 font-bold text-white rounded-xl"
                        placeholder="Ej: 15"
                        required
                      />
                    </div>
                  </div>
                )}

                {/* PRICING */}
                <div className="bg-white/5 p-4 rounded-xl border border-white/5 space-y-3">
                  <h4 className="text-xs font-black text-blue-400 uppercase tracking-widest">Precio de Venta (Bs.)</h4>
                  <div className="space-y-1">
                    <Label className="text-[10px] text-white/40 font-bold uppercase">Precio final de venta</Label>
                    <Input
                      type="number"
                      min={0}
                      value={toEditableNumber(editItem.salePrice)}
                      onChange={e => updateDraft({ salePrice: e.target.value === '' ? '' : Number(e.target.value) })}
                      className="bg-black/40 border-white/10 h-11 font-bold text-blue-400 rounded-xl"
                      placeholder="Ej: 150"
                      required
                    />
                  </div>
                </div>

                {/* IMAGES */}
                <div className="bg-white/5 p-4 rounded-xl border border-white/5 space-y-4">
                  <h4 className="text-xs font-black text-white uppercase tracking-wider">Imágenes del Producto</h4>
                  
                  {/* Main Image */}
                  <div className="space-y-1.5">
                    <Label className="text-[10px] text-white/40 font-bold uppercase">Imagen Principal</Label>
                    <div className="w-full h-32 bg-black/40 rounded-xl border border-dashed border-white/10 flex items-center justify-center overflow-hidden">
                      {editItem.imageUrl ? <img src={editItem.imageUrl} className="w-full h-full object-cover" alt="preview"/> : <ImageIcon className="w-8 h-8 text-white/10"/>}
                    </div>
                    <div className="flex gap-2 mt-2">
                      <Input placeholder="URL de imagen..." value={editItem.imageUrl||''} onChange={e=>updateDraft({ imageUrl: e.target.value })} className="bg-black/40 border-white/10 h-10 text-sm rounded-xl text-white flex-1"/>
                      <FileUploader onUploadingChange={trackImageUpload} onUpload={(url)=>updateDraft({ imageUrl: url })} folder="inventory" />
                    </div>
                  </div>

                  {/* Secondary Images */}
                  <div className="space-y-2">
                    <Label className="text-[10px] text-white/40 font-bold uppercase block">
                      Imágenes adicionales (Galería)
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
                                  setEditItem(current => {
                                    if (!current) return current;
                                    const updatedUrls = [...(current.additionalImageUrls || [])];
                                    updatedUrls[index] = e.target.value;
                                    return { ...current, additionalImageUrls: updatedUrls };
                                  });
                                }}
                                className="bg-black/40 border-white/10 h-10 text-xs rounded-xl text-white flex-1"
                              />
                              <FileUploader onUploadingChange={trackImageUpload} onUpload={(newUrl)=>{
                                setEditItem(current => {
                                  if (!current) return current;
                                  const updatedUrls = [...(current.additionalImageUrls || [])];
                                  if (index >= updatedUrls.length) return current;
                                  updatedUrls[index] = newUrl;
                                  return { ...current, additionalImageUrls: updatedUrls };
                                });
                              }} folder="inventory" />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                disabled={pendingImageUploads > 0 || savingDraft}
                                onClick={() => {
                                  setEditItem(current => current ? {
                                    ...current,
                                additionalImageUrls: (current.additionalImageUrls || []).filter((_url: string, idx: number) => idx !== index),
                                  } : current);
                                }}
                                className="h-9 w-9 rounded-xl text-red-400 hover:text-red-300 hover:bg-red-500/10 shrink-0 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          ))}
                          <Button
                            type="button"
                            disabled={pendingImageUploads > 0 || savingDraft}
                            onClick={() => {
                              setEditItem(current => current ? {
                                ...current,
                                additionalImageUrls: [...(current.additionalImageUrls || []), ''],
                              } : current);
                            }}
                            className="bg-white/5 border border-white/5 hover:bg-white/10 text-white/80 font-bold h-9 px-3 text-xs rounded-lg w-full"
                          >
                            + Agregar Imagen
                          </Button>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>
            </div>

            {draftNotice && <p role="status" className="mx-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm font-semibold text-emerald-200">{draftNotice}</p>}

            {/* Modal Footer */}
            <div className="p-6 border-t border-white/10 flex justify-end gap-3 bg-black/15">
              {saveError && <p role="alert" className="mr-auto max-w-xl self-center text-sm font-bold text-red-300">{saveError}</p>}
              <Button type="button" disabled={pendingImageUploads > 0 || savingDraft} onClick={closeEditor} className="bg-white/5 border border-white/5 text-white/80 hover:bg-white/10 rounded-xl h-12 px-6 font-bold text-xs">
                Cancelar
              </Button>
              <Button type="submit" disabled={pendingImageUploads > 0 || savingDraft} className="bg-brand-yellow text-brand-black hover:bg-brand-yellow/90 font-black rounded-xl h-12 px-6 text-xs">
                {savingDraft ? 'Guardando…' : pendingImageUploads > 0 ? 'Esperando imágenes…' : 'Guardar Producto'}
              </Button>
            </div>
          </form>
        </div>
      )}

      <InventoryDraftConflictDialog
        open={Boolean(draftConflict)}
        itemName={String(editItem?.name || 'Producto de tienda')}
        conflicts={draftConflict?.conflicts || []}
        busy={draftConflictBusy}
        error={draftConflictError}
        onOpenChange={open => { if (!open) { setDraftConflict(null); setDraftConflictError(''); } }}
        onUseServerValues={useServerInventoryValues}
        onApplyManualDelta={applyManualInventoryDelta}
      />

      {/* DELETE CONFIRM DIALOG */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md bg-black/60">
          <div className="bg-brand-charcoal border border-white/10 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-white">¿Confirmar eliminación?</h3>
            <p className="text-sm text-white/60 leading-relaxed">
              ¿Estás seguro de que deseas eliminar el producto <span className="font-bold text-white">"{deleteConfirm.name}"</span>? Esta acción no se puede deshacer.
            </p>
            <div className="flex gap-3 pt-2">
              <Button onClick={() => setDeleteConfirm(null)} className="flex-1 bg-white/5 border border-white/5 text-white/80 hover:bg-white/10 rounded-xl h-12 font-bold text-xs">
                Cancelar
              </Button>
              <Button onClick={handleDelete} className="flex-1 h-12 rounded-xl font-bold bg-red-600 text-white hover:bg-red-500 shadow-lg shadow-red-600/20 text-xs">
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
              <h3 className="text-xl font-black text-white">Administrar Categorías de Tienda</h3>
              <Button variant="ghost" size="icon" onClick={() => setCategoryManagerOpen(false)} className="w-8 h-8 rounded-lg text-white/40 hover:text-white hover:bg-white/10">
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* Add Category Form */}
            <div className="flex gap-2">
              <Input
                placeholder="Nueva categoría tienda..."
                value={newCategoryName}
                onChange={e => setNewCategoryName(e.target.value)}
                className="bg-black/40 border-white/10 h-10 text-sm rounded-xl text-white flex-1 focus:ring-brand-yellow/50"
              />
              <Button
                onClick={async () => {
                  const trimmed = newCategoryName.trim();
                  if (!trimmed) return;
                  try {
                    await addShopCategory(trimmed);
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
              {shopCategories.map((cat, idx) => {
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
                      const list = [...shopCategories];
                      const item = list[draggedIndex];
                      list.splice(draggedIndex, 1);
                      list.splice(idx, 0, item);
                      await reorderShopCategories(list);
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
                                await updateShopCategory(cat, editingVal);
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
                              await updateShopCategory(cat, editingVal);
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
                            aria-label={`Edit English translation for ${cat}`}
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
                                  await deleteShopCategory(cat);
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
                          catch (error) { alert(error instanceof Error ? error.message : 'Could not save translation.'); }
                        }}>Save EN</Button>
                      </div>
                    )}
                  </div>
                );
              })}
              {shopCategories.length === 0 && (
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
