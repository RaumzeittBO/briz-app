import { phoneIdentity } from '@/lib/phoneIdentity';
import { useState, useEffect, useRef, useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useStore } from '@/context/StoreContext';
import { useAuth } from '@/context/AuthContext';
import { CustomerPickerDialog, getCustomerOrigin } from '@/components/admin/CustomerPickerDialog';
import { uploadManualCustomerPrivateFile, type ManualCustomerFileLabel } from '@/lib/customerPrivateUpload';
import { uploadRentalCustodyDocument } from '@/lib/rentalCustodyUpload';
import { httpsCallable } from 'firebase/functions';
import { functions } from '@/lib/firebase';
import type { ComboComponent, ComboProduct, InventoryItem, Rental } from '@/context/StoreContext';
import { toBoliviaDateString } from '@/lib/dateUtils';
import { 
  Trash2, 
  CalendarClock, 
  Info, 
  Phone, 
  CreditCard, 
  Clock, 
  CheckCircle2, 
  Search, 
  Volume2, 
  VolumeX, 
  Check, 
  Ban, 
  Calendar,
  Wallet,
  ExternalLink,
  ShieldCheck,
  AlertTriangle,
  Edit3,
  Save,
  Minus,
  Plus,
  ShoppingBag,
  Users,
  Bike,
  RotateCcw
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { generateAdminReplyWhatsAppLink } from '@/lib/whatsapp';
import { associateManualRentalCustomer, finishFreeTimeRental, listFreeTimeRentals, recordRentalPaymentMovement as recordFreeTimePayment, runAdminRentalAction, startFreeTimeRental, updateFreeTimeDocumentCustody, updateRentalGroup } from '@/lib/backend';
import { isEligibleRentalAddon } from '@/lib/rentalAddonEligibility';
import { getAccessoryAddonUnitPrice } from '@/lib/rentalPricing';
import { getAvailableStockForInterval, getComboAvailabilityDiagnostics, type ComboAvailabilityReport } from '@/lib/rentalAvailability';
import { formatElapsedHms, summarizeRentalPaymentMethods, type RentalPaymentMovement } from '@/lib/rentalReportMoney';

// Mappers for Spanish Translation
const statusLabels: Record<string, string> = {
  'pending': 'Pendiente',
  'Pendiente': 'Pendiente',
  'confirmed': 'Confirmado',
  'Confirmado': 'Confirmado',
  'delivered': 'Entregado (En Uso)',
  'Entregado': 'Entregado (En Uso)',
  'cancelled': 'Cancelado',
  'Cancelado': 'Cancelado',
  'expired': 'Expirado',
  'returned': 'Devuelto',
  'Devuelto': 'Devuelto',
};

const statusColors: Record<string, string> = {
  'pending': 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20',
  'Pendiente': 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20',
  'confirmed': 'bg-green-500/10 text-green-400 border-green-500/20',
  'Confirmado': 'bg-green-500/10 text-green-400 border-green-500/20',
  'delivered': 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  'Entregado': 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  'cancelled': 'bg-red-500/10 text-red-400 border-red-500/20',
  'Cancelado': 'bg-red-500/10 text-red-400 border-red-500/20',
  'expired': 'bg-zinc-500/10 text-zinc-400 border-white/5',
  'returned': 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  'Devuelto': 'bg-blue-500/10 text-blue-400 border-blue-500/20',
};

const paymentStatusLabels: Record<string, string> = {
  'unpaid': 'No Pagado',
  'pending_review': 'En Revisión (QR)',
  'paid': 'Pagado',
};

const paymentStatusColors: Record<string, string> = {
  'unpaid': 'bg-red-500/10 text-red-400 border-red-500/20',
  'pending_review': 'bg-amber-500/10 text-amber-400 border-amber-500/20',
  'paid': 'bg-blue-500/10 text-blue-400 border-blue-500/20',
};

export interface GroupedRental {
  id: string;
  reservationCode: string;
  customerName: string;
  customerId?: string;
  customerPending?: boolean;
  customerPhone: string;
  customerCI: string;
  paymentMethod: string;
  paymentStatus: Rental['paymentStatus'];
  status: Rental['status'];
  createdAt: string;
  createdDate?: string;
  updatedAt: string;
  lastUpdatedBy?: string;
  paymentProofUrl?: string;
  deliveryService?: boolean;
  pickupService?: boolean;
  mapsLink?: string;
  notes?: string;
  deliveredAt?: string;
  returnedAt?: string;
  damagedOnReturn?: boolean;
  returnConditionNotes?: string;
  lateFee?: number;
  freeTimeMode?: boolean;
  items: Rental[];
  total: number;
}

type RentalEditItem = {
  id: string;
  isNew?: boolean;
  productId: string;
  productName: string;
  productType: 'single' | 'combo';
  selectedWheelSize?: string;
  quantity: number;
  total: number;
};

type RentalEditForm = {
  date: string;
  pickupTime: string;
  duration: string;
  deliveryService: boolean;
  pickupService: boolean;
  mapsLink: string;
  notes: string;
  items: RentalEditItem[];
};

const buildEditForm = (group: GroupedRental): RentalEditForm => ({
  date: group.items[0]?.date || '',
  pickupTime: group.items[0]?.pickupTime || '',
  duration: group.items[0]?.duration || '',
  deliveryService: Boolean(group.deliveryService),
  pickupService: Boolean(group.pickupService),
  mapsLink: group.mapsLink || '',
  notes: group.notes || '',
  items: group.items.map(item => ({
    id: item.id,
    productId: item.productId,
    productName: item.productNameSnapshot || item.productName,
    productType: item.productType || 'single',
    selectedWheelSize: item.selectedWheelSize || '',
    quantity: item.quantity,
    total: item.total || 0,
  })),
});

const getGroupedRentals = (rentalsList: Rental[]): GroupedRental[] => {
  const groups: Record<string, GroupedRental> = {};
  
  rentalsList.forEach(r => {
    const code = r.reservationCode || r.id;
    if (!groups[code]) {
      groups[code] = {
        id: code,
        reservationCode: r.reservationCode || '',
        customerName: r.customerName,
        customerId: r.customerId,
        customerPending: r.customerPending === true,
        customerPhone: r.customerPhone,
        customerCI: r.customerCI,
        paymentMethod: r.paymentMethod,
        paymentStatus: r.paymentStatus,
        status: r.status,
        createdAt: r.createdAt || r.createdDate || '',
        createdDate: r.createdDate,
        updatedAt: r.updatedAt || '',
        lastUpdatedBy: r.lastUpdatedBy,
        paymentProofUrl: r.paymentProofUrl,
        deliveryService: r.deliveryService,
        pickupService: r.pickupService,
        mapsLink: r.mapsLink,
        notes: r.notes,
        deliveredAt: r.deliveredAt,
        returnedAt: r.returnedAt,
        damagedOnReturn: r.damagedOnReturn,
        returnConditionNotes: r.returnConditionNotes,
        lateFee: r.lateFee,
        freeTimeMode: r.freeTimeMode === true,
        items: [],
        total: 0
      };
    }
    groups[code].items.push(r);
    groups[code].total += r.total || 0;
    
    if (r.deliveryService) groups[code].deliveryService = true;
    if (r.pickupService) groups[code].pickupService = true;
    if (r.mapsLink) groups[code].mapsLink = r.mapsLink;
    if (r.deliveredAt) groups[code].deliveredAt = r.deliveredAt;
    if (r.returnedAt) groups[code].returnedAt = r.returnedAt;
    if (r.damagedOnReturn) groups[code].damagedOnReturn = true;
    if (r.returnConditionNotes) groups[code].returnConditionNotes = r.returnConditionNotes;
    if (r.lateFee && (!groups[code].lateFee || r.lateFee > groups[code].lateFee!)) {
      groups[code].lateFee = r.lateFee;
    }
    if (r.notes && !groups[code].notes?.includes(r.notes)) {
      groups[code].notes = groups[code].notes ? `${groups[code].notes} | ${r.notes}` : r.notes;
    }
    if (r.paymentProofUrl) groups[code].paymentProofUrl = r.paymentProofUrl;
    if (new Date(r.updatedAt || '').getTime() > new Date(groups[code].updatedAt).getTime()) {
      groups[code].updatedAt = r.updatedAt;
      groups[code].lastUpdatedBy = r.lastUpdatedBy;
    }
  });
  
  return Object.values(groups).map(group => {
    if (group.items.every(item => typeof item.groupUnitNumber === 'number')) {
      group.items.sort((left, right) => left.groupUnitNumber! - right.groupUnitNumber!);
    }
    const delivered = group.items.find(item => ['delivered', 'Entregado'].includes(item.status));
    return delivered ? { ...group, status: delivered.status, returnedAt: undefined } : group;
  });
};

const getReturnDateTime = (dateStr: string, pickupTimeStr: string, durationStr: string): Date => {
  const [year, month, day] = (dateStr || '2026-01-01').split('-').map(Number);
  const [hours, minutes] = (pickupTimeStr || '09:00').split(':').map(Number);
  const startDate = new Date(year, month - 1, day, hours || 9, minutes || 0, 0, 0);
  
  let durationHours = 24;
  const norm = (durationStr || '').toLowerCase();
  if (norm.includes('semana') || norm.includes('week')) durationHours = 24 * 7;
  else if (norm.includes('mes') || norm.includes('month')) durationHours = 24 * 30;
  else {
    const match = norm.match(/\d+/);
    if (match) durationHours = Number(match[0]);
  }
  
  startDate.setHours(startDate.getHours() + durationHours);
  return startDate;
};

const isPastDue = (group: GroupedRental): boolean => {
  if (group.freeTimeMode && group.status !== 'returned') return false;
  const firstItem = group.items[0];
  if (!firstItem) return false;
  const isActive =
    group.status === 'confirmed' ||
    group.status === 'Confirmado' ||
    group.status === 'delivered' ||
    group.status === 'Entregado';
  if (!isActive) return false;
  
  const returnDate = getReturnDateTime(firstItem.date, firstItem.pickupTime, firstItem.duration);
  return returnDate.getTime() < Date.now();
};

const comparePhones = (p1?: string, p2?: string): boolean => {
  if (!p1 || !p2) return false;
  const c1 = phoneIdentity(p1);
  const c2 = phoneIdentity(p2);
  return c1.length >= 7 && c1 === c2;
};

const compareCIs = (ci1?: string, ci2?: string): boolean => {
  if (!ci1 || !ci2) return false;
  const c1 = ci1.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const c2 = ci2.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return c1 === c2;
};

function ReservationAge({ createdAt }: { createdAt?: string }) {
  const [minutes, setMinutes] = useState(0);

  useEffect(() => {
    if (!createdAt) return;
    const calculateMinutes = () => {
      const elapsedMs = Date.now() - new Date(createdAt).getTime();
      setMinutes(Math.max(0, Math.floor(elapsedMs / 60000)));
    };
    calculateMinutes();
    const interval = setInterval(calculateMinutes, 15000);
    return () => clearInterval(interval);
  }, [createdAt]);

  const isOld = minutes >= 30;

  return (
    <Badge 
      className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase flex items-center gap-1 border ${
        isOld 
          ? 'bg-red-500/20 text-red-400 border-red-500/30 animate-pulse' 
          : minutes >= 15 
            ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' 
            : 'bg-zinc-500/10 text-zinc-400 border-white/5'
      }`}
    >
      <Clock className="w-3 h-3" />
      Hace {minutes} min{minutes !== 1 ? 's' : ''} {isOld ? '⚠️' : ''}
    </Badge>
  );
}

function FreeTimeClock({ startedAtMs, clockOffsetMs }: { startedAtMs?: number; clockOffsetMs: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const startedAt = Number(startedAtMs);
  if (!Number.isFinite(startedAt) || startedAt <= 0) return <span className="font-mono tabular-nums">--:--:--</span>;
  const seconds = Math.max(0, Math.floor((now + clockOffsetMs - startedAt) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return <span className="font-mono tabular-nums">{String(hours).padStart(2, '0')}:{String(minutes).padStart(2, '0')}:{String(rest).padStart(2, '0')}</span>;
}

export default function AdminRentalsPage() {
  const { adminProfile } = useAuth();
  const { 
    rentals, 
    inventory,
    combos,
    customers,
    calculatePrice,
    createRentalGroup,
    rentalPaymentMovements,
    recordRentalPaymentMovement,
    bikeCategories,
    publicBusinessConfig
  } = useStore();

  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const hasActiveFreeTime = rentals.some(rental => rental.freeTimeState === 'active');
  useEffect(() => {
    if (!hasActiveFreeTime) return;
    let active = true;
    const syncClock = async () => {
      const sentAt = Date.now();
      try {
        const { serverNowMs } = await listFreeTimeRentals();
        if (active && Number.isFinite(serverNowMs)) setClockOffsetMs(serverNowMs - (sentAt + Date.now()) / 2);
      } catch {
        // The displayed clock remains an estimate; the server settles the rental.
      }
    };
    void syncClock();
    const timer = window.setInterval(() => void syncClock(), 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [hasActiveFreeTime]);

  const paymentMethodsFor = (group: Pick<GroupedRental, 'items' | 'reservationCode' | 'id'>) => {
    const code = group.reservationCode || group.id;
    const persisted = rentalPaymentMovements.filter(movement => movement.reservationCode === code);
    const persistedIds = new Set(persisted.map(movement => String(movement.movementId || movement.id || '')));
    const summary = summarizeRentalPaymentMethods(
      group.items,
      [...persisted, ...optimisticPaymentMovements.filter(movement => movement.reservationCode === code && !persistedIds.has(String(movement.movementId || movement.id || '')))],
    );
    const entries = (Object.entries(summary.byMethod) as Array<[string, number]>)
      .filter(([, amount]) => amount > 0.001)
      .map(([method, amount]) => `${method} Bs. ${amount.toFixed(2)}`);
    if (summary.refunds > 0) entries.push(`Reembolsos Bs. ${summary.refunds.toFixed(2)}`);
    if (summary.corrections > 0) entries.push(`Ajustes Bs. ${summary.corrections.toFixed(2)}`);
    return { summary, label: entries.length ? entries.join(' · ') : 'Pendiente de cobro' };
  };

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<string>('all');
  const [selected, setSelected] = useState<GroupedRental | null>(null);
  const [showClientProfile, setShowClientProfile] = useState(false);
  const [editingOrder, setEditingOrder] = useState(false);
  const [editForm, setEditForm] = useState<RentalEditForm | null>(null);
  const [searchProductQuery, setSearchProductQuery] = useState('');

  // Return modal state (for damaged units / condition notes / late fees)
  const [returnModalGroup, setReturnModalGroup] = useState<GroupedRental | null>(null);
  const [returnDamagedUnits, setReturnDamagedUnits] = useState(0);
  const [returnNotes, setReturnNotes] = useState('');
  const [returnActualTime, setReturnActualTime] = useState(new Date().toTimeString().slice(0, 5));
  const [returnExtraHoursFee, setReturnExtraHoursFee] = useState(0);
  const [returnDamageFee, setReturnDamageFee] = useState(0);
  const [returnPhysicalDocReturned, setReturnPhysicalDocReturned] = useState(true);
  const [returnSelectedIds, setReturnSelectedIds] = useState<string[]>([]);
  const [returnRegisterPayment, setReturnRegisterPayment] = useState(false);
  const [returnPaymentMethod, setReturnPaymentMethod] = useState<'Efectivo' | 'QR' | 'Transferencia'>('Efectivo');
  const [returnPaymentAmount, setReturnPaymentAmount] = useState('');
  const [paymentModalGroup, setPaymentModalGroup] = useState<GroupedRental | null>(null);
  const [freeTimeReceiptGroup, setFreeTimeReceiptGroup] = useState<GroupedRental | null>(null);
  const [custodySaving, setCustodySaving] = useState(false);
  const [paymentType, setPaymentType] = useState<'receipt' | 'refund' | 'correction'>('receipt');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'Efectivo' | 'QR' | 'Transferencia'>('Efectivo');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentReason, setPaymentReason] = useState('');
  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [optimisticPaymentMovements, setOptimisticPaymentMovements] = useState<RentalPaymentMovement[]>([]);
  const paymentAttemptRef = useRef<{ fingerprint: string; actualAt: string; idempotencyKey: string } | null>(null);
  const actionLockRef = useRef(new Set<string>());
  const [busyActionByGroup, setBusyActionByGroup] = useState<Record<string, string>>({});

  // Manual Rental Wizard States
  const [newRentalModalOpen, setNewRentalModalOpen] = useState(false);
  const manualCreateLockRef = useRef(false);
  const [creatingManualRental, setCreatingManualRental] = useState(false);
  const [pendingCustomerLinkCode, setPendingCustomerLinkCode] = useState('');
  const [linkCustomerMode, setLinkCustomerMode] = useState<'existing' | 'new'>('existing');
  const [linkCustomerId, setLinkCustomerId] = useState('');
  const [linkCustomerData, setLinkCustomerData] = useState({ name: '', phone: '', ci: '', email: '', nacionalidad: '', departamento: '' });
  const [linkCustomerSaving, setLinkCustomerSaving] = useState(false);
  const [linkCustomerError, setLinkCustomerError] = useState('');
  const [linkCustomerFiles, setLinkCustomerFiles] = useState<Record<ManualCustomerFileLabel, File | null>>({ autofoto: null, documento: null, documentoReverso: null });
  const [linkedCustomerForPending, setLinkedCustomerForPending] = useState<{ reservationCode: string; customerId: string } | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [customerPickerTarget, setCustomerPickerTarget] = useState<'wizard' | 'link'>('wizard');
  const [customerPickerInitialSearch, setCustomerPickerInitialSearch] = useState('');
  const [newRentalStep, setNewRentalStep] = useState(1);
  const [newRentalFlow, setNewRentalFlow] = useState<'immediate' | 'future'>('immediate');
  const [isFreeTime, setIsFreeTime] = useState(false);
  const [newRentalDocumentType, setNewRentalDocumentType] = useState<'fisico' | 'digital' | 'pendiente'>('pendiente');
  const [newRentalDocumentCustody, setNewRentalDocumentCustody] = useState('');
  const [unitDocuments, setUnitDocuments] = useState<Record<string, { type: 'physical' | 'digital' | 'pending' | 'exception'; note: string }>>({});
  const [unitDocumentFiles, setUnitDocumentFiles] = useState<Record<string, File>>({});
  const [newRentalQuickPhone, setNewRentalQuickPhone] = useState('');
  const [newRentalQuickName, setNewRentalQuickName] = useState('');
  const [newRentalStore, setNewRentalStore] = useState('');
  const [newRentalCart, setNewRentalCart] = useState<any[]>([]);
  const [newRentalForm, setNewRentalForm] = useState({
      date: toBoliviaDateString(),
      pickupTime: new Date().toTimeString().slice(0, 5),
      duration: '1 hora',
      deliveryService: false,
      pickupService: false,
      mapsLink: '',
      notes: '',
      paymentMethod: 'efectivo',
      paymentStatus: 'unpaid' as 'unpaid' | 'paid',
      status: 'confirmed' as 'confirmed' | 'pending'
  });
  const [newRentalCustomerMode, setNewRentalCustomerMode] = useState<'existing' | 'new' | 'pending'>('existing');
  const [newRentalSelectedCustomerId, setNewRentalSelectedCustomerId] = useState<string | null>(null);
  const [newRentalCustomerData, setNewRentalCustomerData] = useState({
      name: '',
      phone: '',
      ci: '',
      email: '',
      nacionalidad: '',
      departamento: '',
      comoNosConociste: '',
      autofotoUrl: '',
      documentoUrl: '',
      documentoReversoUrl: ''
  });

  useEffect(() => {
    setShowClientProfile(false);
    setEditingOrder(false);
    setEditForm(selected ? buildEditForm(selected) : null);
    setSearchProductQuery('');
  }, [selected]);
  
  // Real-time Sound Notification state
  const [soundEnabled, setSoundEnabled] = useState(true);
  const prevPendingCountRef = useRef(0);

  const playNotificationSound = () => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.12);
      
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4);
      
      osc.connect(gain);
      gain.connect(ctx.destination);
      
      osc.start();
      osc.stop(ctx.currentTime + 0.4);
    } catch (e) {
      console.warn('Audio contextual play blocked or unsupported', e);
    }
  };

  const groupedRentals = useMemo(() => {
    return getGroupedRentals(rentals);
  }, [rentals]);

  const currentPendingGroups = useMemo(() => {
    return groupedRentals.filter(g => g.status === 'pending' || g.status === 'Pendiente');
  }, [groupedRentals]);

  useEffect(() => {
    const prevCount = prevPendingCountRef.current;
    const currentCount = currentPendingGroups.length;
    
    if (currentCount > prevCount && soundEnabled) {
      playNotificationSound();
    }
    prevPendingCountRef.current = currentCount;
  }, [currentPendingGroups, soundEnabled]);

  const todayStr = toBoliviaDateString();

  const stats = {
    pendingToday: groupedRentals.filter(g => 
      (g.status === 'pending' || g.status === 'Pendiente') && 
      (toBoliviaDateString(g.createdAt || g.createdDate || '') === todayStr || g.items[0]?.date === todayStr)
    ).length,
    
    confirmedToday: groupedRentals.filter(g => 
      (g.status === 'confirmed' || g.status === 'Confirmado' || g.status === 'delivered' || g.status === 'Entregado') && 
      (toBoliviaDateString(g.updatedAt || g.createdAt || '') === todayStr || g.items[0]?.date === todayStr)
    ).length,

    paidToday: groupedRentals.filter(g => 
      g.paymentStatus === 'paid' && 
      (toBoliviaDateString(g.updatedAt || g.createdAt || '') === todayStr || g.items[0]?.date === todayStr)
    ).length,

    expiredToday: groupedRentals.filter(g => 
      (g.status === 'expired') && 
      (toBoliviaDateString(g.updatedAt || g.createdAt || '') === todayStr)
    ).length
  };

  const filteredGrouped = useMemo(() => {
    return groupedRentals
      .filter(g => {
        if (filter !== 'all') {
          if (filter === 'pending') return g.status === 'pending' || g.status === 'Pendiente';
          if (filter === 'confirmed') return g.status === 'confirmed' || g.status === 'Confirmado';
          if (filter === 'delivered') return g.status === 'delivered' || g.status === 'Entregado';
          if (filter === 'returned') return g.status === 'returned' || g.status === 'Devuelto';
          if (filter === 'cancelled') return g.status === 'cancelled' || g.status === 'Cancelado';
          if (filter === 'expired') return g.status === 'expired';
          return g.status === filter;
        }
        return true;
      })
      .filter(g => {
        const q = search.toLowerCase();
        const matchItems = g.items.some(item => item.productName.toLowerCase().includes(q));
        return (
          g.customerName.toLowerCase().includes(q) || 
          g.reservationCode.toLowerCase().includes(q) ||
          matchItems
        );
      })
      .sort((a, b) => new Date(b.createdAt || b.createdDate || '').getTime() - new Date(a.createdAt || a.createdDate || '').getTime());
  }, [groupedRentals, filter, search]);

  const runExclusiveAction = async (groupId: string, action: string, operation: () => Promise<void>) => {
    if (actionLockRef.current.has(groupId)) return false;
    actionLockRef.current.add(groupId);
    setBusyActionByGroup(current => ({ ...current, [groupId]: action }));
    try { await operation(); return true; }
    finally {
      actionLockRef.current.delete(groupId);
      setBusyActionByGroup(current => {
        const next = { ...current };
        delete next[groupId];
        return next;
      });
    }
  };

  const handleConfirmGroup = async (group: GroupedRental) => {
    const ids = group.items.map(item => item.id);
    try {
      const completed = await runExclusiveAction(group.id, 'confirm', async () => {
        await runAdminRentalAction('confirm', ids);
        if (selected?.id === group.id) setSelected(prev => prev?.id === group.id ? {
          ...prev, status: 'confirmed', items: prev.items.map(item => ({ ...item, status: 'confirmed' }))
        } : prev);
      });
      return completed;
    } catch (error) {
      alert(`Error al confirmar la reserva:\n${error instanceof Error ? error.message : 'No hay stock disponible para todos los componentes.'}`);
      return false;
    }
  };

  const handleDeliverGroup = async (group: GroupedRental) => {
    const ids = group.items.map(item => item.id);
    try {
      const completed = await runExclusiveAction(group.id, 'deliver', async () => { await runAdminRentalAction('deliver', ids); });
      if (!completed) return false;
      if (selected?.id === group.id) setSelected(prev => prev?.id === group.id ? ({ ...prev, status: 'delivered', deliveredAt: new Date().toISOString(), items: prev.items.map(item => ({ ...item, status: 'delivered' })) }) : prev);
      return true;
    } catch (error) { alert(`Error al entregar la reserva:\n${error instanceof Error ? error.message : 'Intenta nuevamente.'}`); return false; }
  };

  const handleCancelGroup = async (group: GroupedRental) => {
    if (!confirm('¿Seguro que deseas cancelar esta reserva de alquiler? Si estaba confirmada, el stock se restaurará automáticamente.')) return;
    const ids = group.items.map(item => item.id);
    try {
      const completed = await runExclusiveAction(group.id, 'cancel', async () => { await runAdminRentalAction('cancel', ids); });
      if (!completed) return false;
      if (selected?.id === group.id) setSelected(null);
      return true;
    } catch (error) { alert(`Error al cancelar la reserva:\n${error instanceof Error ? error.message : 'Intenta nuevamente.'}`); return false; }
  };

  const openReturnDialog = (group: GroupedRental) => {
    setReturnModalGroup(group);
    const deliveredIds = group.items.filter(item => ['delivered', 'Entregado'].includes(item.status)).map(item => item.id);
    setReturnSelectedIds(group.freeTimeMode ? deliveredIds.slice(0, 1) : deliveredIds);
    setReturnDamagedUnits(0);
    setReturnNotes('');
    setReturnActualTime(new Date().toTimeString().slice(0, 5));
    setReturnExtraHoursFee(0);
    setReturnDamageFee(0);
    setReturnPhysicalDocReturned(group.items.length === 1 && group.items.some(item => item.documentCustodyType === 'physical' || !item.documentCustodyType));

    const totalPaid = group.items.reduce((sum, item) => sum + (item.amountPaid || (item.paymentStatus === 'paid' ? item.total : 0)), 0);
    const pendingBalance = Math.max(0, group.total - totalPaid);
    if (pendingBalance > 0) {
      setReturnRegisterPayment(true);
      setReturnPaymentAmount(String(pendingBalance));
    } else {
      setReturnRegisterPayment(false);
      setReturnPaymentAmount('0');
    }
    setReturnPaymentMethod('Efectivo');
  };

  const handleConfirmReturnGroup = async () => {
    if (!returnModalGroup) return;
    const group = returnModalGroup;
    const delivered = group.items.filter(item => ['delivered', 'Entregado'].includes(item.status));
    const ids = returnSelectedIds.filter(id => delivered.some(item => item.id === id));
    const partial = ids.length < delivered.length || delivered.length < group.items.length;
    if (!ids.length) return false;
    if (!group.freeTimeMode && returnDamagedUnits > 0 && ids.length > 1) {
      alert('Selecciona una sola línea para registrar el daño en la bicicleta correcta.');
      return false;
    }
    if (!group.freeTimeMode && !window.confirm('¿Registrar la devolución de ' + ids.length + ' línea(s)?')) return false;
    const hasPhysicalDocument = delivered.some(item => ids.includes(item.id) && (item.documentCustodyType === 'physical' || !item.documentCustodyType));
    const amountToCollect = Number(returnPaymentAmount) || 0;

    const conditionNotesParts: string[] = [];
    if (hasPhysicalDocument && ids.length === 1 && returnPhysicalDocReturned) {
      conditionNotesParts.push('[CUSTODIA]: Documento de identidad físico devuelto al cliente conforme.');
    }
    if (returnExtraHoursFee > 0) {
      conditionNotesParts.push(`[AJUSTE TIEMPO]: Recargo por tiempo adicional Bs. ${returnExtraHoursFee}`);
    }
    if (returnDamageFee > 0) {
      conditionNotesParts.push(`[AJUSTE DAÑOS]: Recargo por daños/reparaciones Bs. ${returnDamageFee}`);
    }
    if (returnNotes.trim()) {
      conditionNotesParts.push(returnNotes.trim());
    }
    const finalConditionNotes = conditionNotesParts.join(' | ');

    if (group.freeTimeMode) {
      const row = delivered.find(item => item.id === ids[0])!;
      const storageKey = `briz_free_time_finish_${row.id}`;
      const fingerprint = JSON.stringify({ sessionId: row.id, damaged: returnDamagedUnits > 0, conditionNotes: finalConditionNotes, documentReturned: returnPhysicalDocReturned });
      let attempt: { fingerprint: string; key: string } | null = null;
      try { attempt = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as { fingerprint: string; key: string } | null; } catch { /* create a fresh idempotent request */ }
      if (!attempt || attempt.fingerprint !== fingerprint) {
        attempt = { fingerprint, key: `ft_${crypto.randomUUID().replaceAll('-', '')}` };
        sessionStorage.setItem(storageKey, JSON.stringify(attempt));
      }
      try {
        const resultRef: { value?: Awaited<ReturnType<typeof finishFreeTimeRental>> } = {};
        const completed = await runExclusiveAction(group.id, 'return', async () => {
          resultRef.value = await finishFreeTimeRental({
            sessionId: row.id,
            idempotencyKey: attempt!.key,
            damaged: returnDamagedUnits > 0,
            conditionNotes: finalConditionNotes || undefined,
            documentReturned: returnPhysicalDocReturned,
          });
        });
        const result = resultRef.value;
        if (!completed || !result) return false;
        sessionStorage.removeItem(storageKey);
        const settledGroup: GroupedRental = {
          ...group,
          total: group.total - (row.total || 0) + (Number(result.total) || 0),
          returnedAt: delivered.length === 1 ? result.closedAt || undefined : undefined,
          status: delivered.length === 1 ? 'returned' : group.status,
          items: group.items.map(item => item.id === row.id ? {
            ...item,
            status: 'returned',
            total: Number(result.total) || 0,
            returnedAt: result.closedAt || undefined,
            endTimestamp: result.closedAt ? new Date(result.closedAt).getTime() : undefined,
            freeTimeElapsedMilliseconds: result.elapsedMilliseconds,
            freeTimeElapsedSeconds: result.elapsedSeconds,
            freeTimePricing: result.pricing,
            freeTimeState: 'closed',
          } : item),
        };
        setReturnModalGroup(null);
        alert(`Devolución registrada por el servidor. Tiempo real: ${formatElapsedHms(result.elapsedMilliseconds)}. Total liquidado: Bs. ${(Number(result.total) || 0).toFixed(2)}.${(result.pricing as Record<string, unknown> | undefined)?.status === 'excess_review' ? ' El exceso sobre 8 horas queda pendiente de revisión y no se considerará pagado por completo.' : ''}`);
        if ((Number(result.total) || 0) > 0) {
          openPaymentDialog(settledGroup);
          setPaymentAmount(String(Number(result.total).toFixed(2)));
        } else if (group.items.length === 1) setFreeTimeReceiptGroup(settledGroup);
        return true;
      } catch (error) {
        alert(`Error al finalizar Tiempo Libre: ${error instanceof Error ? error.message : 'Puedes reintentar sin duplicar la devolución.'}`);
        return false;
      }
    }

    try {
      const completed = await runExclusiveAction(group.id, 'return', async () => {
        // 1. If payment is recorded on return, write it cleanly into the payment ledger
        if (!partial && returnRegisterPayment && amountToCollect > 0) {
          await recordRentalPaymentMovement({
            rentalIds: ids,
            type: 'receipt',
            amount: amountToCollect,
            method: returnPaymentMethod,
            reason: 'Liquidación al cierre y devolución del alquiler',
            actualAt: new Date().toISOString(),
            idempotencyKey: crypto.randomUUID().replaceAll('-', ''),
          });
        }

        // 2. Perform return and inventory release
        await runAdminRentalAction('return', ids, {
          damagedUnits: returnDamagedUnits,
          conditionNotes: finalConditionNotes || undefined,
          ...(hasPhysicalDocument && ids.length === 1 ? { documentReturned: returnPhysicalDocReturned } : {}),
        });
      });
      if (!completed) return false;
    } catch (error) {
      alert(`Error al registrar la devolución:\n${error instanceof Error ? error.message : 'Intenta nuevamente.'}`);
      return false;
    }

    setReturnModalGroup(null);
    if (selected?.id === group.id) setSelected(null);
    alert(partial ? 'Devolución registrada para las líneas seleccionadas.' :
      returnDamagedUnits > 0
        ? 'Devolución registrada. Las unidades dañadas quedaron apartadas en Mantenimiento/Taller, los pagos fueron registrados y los demás artículos volvieron al stock disponible.'
        : '¡Devolución y cierre registrados con éxito! Pagos liquidados y unidades devueltas al stock disponible.'
    );
    return true;
  };

  const handleExpireGroup = async (group: GroupedRental) => {
    if (!confirm('¿Marcar esta reserva como expirada?')) return;
    try {
      const completed = await runExclusiveAction(group.id, 'expire', async () => { await runAdminRentalAction('expire', group.items.map(item => item.id)); });
      if (!completed) return false;
      if (selected?.id === group.id) setSelected(null);
      return true;
    } catch (error) { alert(`Error al expirar la reserva:\n${error instanceof Error ? error.message : 'Intenta nuevamente.'}`); return false; }
  };

  const openPaymentDialog = (group: GroupedRental, type: 'receipt' | 'refund' | 'correction' = 'receipt') => {
    setPaymentModalGroup(group);
    setPaymentType(type);
    setPaymentAmount(type === 'receipt' ? '' : '');
    setPaymentMethod('Efectivo');
    setPaymentReference('');
    setPaymentReason('');
    setPaymentConfirmed(false);
    paymentAttemptRef.current = null;
  };

  const handleRecordPaymentMovement = async () => {
    if (!paymentModalGroup) return;
    const group = paymentModalGroup;
    try {
      let movementRecorded: { movementId: string } | null = null;
      const completed = await runExclusiveAction(group.id, 'payment', async () => {
        const payable = group.freeTimeMode && group.items.find(item =>
          item.freeTimeState === 'closed' && Number(item.total) > 0
          && ['settled', 'excess_review'].includes(String(item.freeTimePricing?.status || '')));
        const paymentData = {
          rentalIds: payable ? [payable.id] : group.items.map(item => item.id), type: paymentType, amount: Number(paymentAmount), method: paymentMethod,
          ...(paymentReference ? { referenceMovementId: paymentReference } : {}), ...(paymentReason.trim() ? { reason: paymentReason.trim() } : {}),
          ...(paymentType === 'receipt' && paymentMethod !== 'Efectivo' ? { confirmedReceived: paymentConfirmed } : {}),
          ...(paymentType !== 'receipt' ? { confirmed: paymentConfirmed } : {}),
        };
        const fingerprint = JSON.stringify(paymentData);
        if (paymentAttemptRef.current?.fingerprint !== fingerprint) {
          paymentAttemptRef.current = { fingerprint, actualAt: new Date().toISOString(), idempotencyKey: crypto.randomUUID().replaceAll('-', '') };
        }
        const paymentInput = { ...paymentData, actualAt: paymentAttemptRef.current.actualAt, idempotencyKey: paymentAttemptRef.current.idempotencyKey };
        movementRecorded = group.freeTimeMode
          ? await recordFreeTimePayment(paymentInput)
          : await recordRentalPaymentMovement(paymentInput);
      });
      if (!completed) return;
      if (movementRecorded) setOptimisticPaymentMovements(current => [...current, {
        id: movementRecorded!.movementId,
        movementId: movementRecorded!.movementId,
        reservationCode: group.reservationCode || group.id,
        rentalIds: group.items.map(item => item.id),
        type: paymentType,
        amount: Number(paymentAmount),
        method: paymentMethod,
        actualAt: new Date().toISOString(),
        ...(paymentReference ? { referenceMovementId: paymentReference } : {}),
      }]);
      setPaymentModalGroup(null);
      if (group.freeTimeMode && group.items.length > 1 && paymentType === 'receipt') setFreeTimeReceiptGroup(group);
      if (group.freeTimeMode && group.items.length === 1 && paymentType === 'receipt') {
        const paidAfter = Math.round(((Number(group.items[0]?.amountPaid) || 0) + Number(paymentAmount)) * 100) / 100;
        const excessPending = (group.items[0]?.freeTimePricing?.status === 'excess_review');
        setFreeTimeReceiptGroup({
          ...group,
          items: group.items.map(item => ({ ...item, amountPaid: paidAfter, paymentStatus: !excessPending && paidAfter >= group.total ? 'paid' : 'unpaid' })),
          paymentStatus: !excessPending && paidAfter >= group.total ? 'paid' : 'unpaid',
        });
      }
    } catch (error) {
      alert(`Error al registrar el movimiento: ${error instanceof Error ? error.message : 'Intenta nuevamente.'}`);
    }
  };

  const handleDeleteGroup = async (group: GroupedRental) => {
    if (!confirm('¿Cancelar este alquiler? El registro y su historial de pagos se conservarán.')) return;
    const ids = group.items.map(item => item.id);
    try {
      const completed = await runExclusiveAction(group.id, 'cancel', async () => { await runAdminRentalAction('cancel', ids); });
      if (!completed) return false;
      if (selected?.id === group.id) setSelected(null);
      return true;
    } catch (error) { alert(`Error al cancelar la reserva:\n${error instanceof Error ? error.message : 'Intenta nuevamente.'}`); return false; }
  };

  const recalcEditItemPrice = (productType: 'single' | 'combo', productId: string, durationStr: string, qty: number, fallbackTotal: number) => {
    if (productId.startsWith('srv_')) return fallbackTotal;
    const computed = calculatePrice(productType, productId, durationStr, qty);
    return computed > 0 ? computed : fallbackTotal;
  };

  const handleEditDurationChange = (newDuration: string) => {
    setEditForm(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        duration: newDuration,
        items: prev.items.map(item => ({
          ...item,
          total: recalcEditItemPrice(item.productType, item.productId, newDuration, item.quantity, item.total)
        }))
      };
    });
  };

  const updateEditItem = (id: string, updates: Partial<RentalEditItem>) => {
    setEditForm(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map(item => {
          if (item.id !== id) return item;
          const next = { ...item, ...updates };
          if (updates.quantity !== undefined && updates.total === undefined) {
            next.total = recalcEditItemPrice(next.productType, next.productId, prev.duration, next.quantity, next.total);
          }
          return next;
        })
      };
    });
  };

  const removeEditItem = (id: string) => {
    setEditForm(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.filter(item => item.id !== id)
      };
    });
  };

  const handleSaveEditedGroup = async () => {
    if (!selected || !editForm) return;
    try {
    const completed = await runExclusiveAction(selected.id, 'edit', async () => { await updateRentalGroup({
      reservationCode: selected.reservationCode || selected.id,
      rentalIds: selected.items.map(item => item.id),
      date: editForm.date, pickupTime: editForm.pickupTime, duration: editForm.duration,
      deliveryService: editForm.deliveryService, pickupService: editForm.pickupService,
      mapsLink: editForm.mapsLink, notes: editForm.notes,
      items: editForm.items.map(item => ({ id: item.isNew ? '' : item.id, productId: item.productId, productType: item.productType, quantity: Math.max(1, item.quantity), selectedWheelSize: item.selectedWheelSize || '' })),
    }); });
    if (!completed) return false;
    } catch (error) { alert(`Error al guardar los cambios:\n${error instanceof Error ? error.message : 'Intenta nuevamente.'}`); return false; }

    setEditingOrder(false);
    setSelected(null);
    return true;
  };

  const formatDateTime = (isoString?: string) => {
    if (!isoString) return '-';
    try {
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return isoString;
      return d.toLocaleString('es-BO', {
        timeZone: 'America/La_Paz',
        day: '2-digit', 
        month: '2-digit', 
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return isoString;
    }
  };

  const getAgeMinutes = (createdAt?: string): number => {
    if (!createdAt) return 0;
    return Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000);
  };

  // Manual Rental Wizard Helpers
  const [wizardSearch, setWizardSearch] = useState('');
  const [wizardCategory, setWizardCategory] = useState('all');
  const [selectedSizes, setSelectedSizes] = useState<Record<string, string>>({});
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  const getCartLineUnitPrice = (cartItem: typeof newRentalCart[number]): number | null => {
    if (isFreeTime) return 0;
    if (cartItem.product.itemType === 'accessory') {
      const hasBaseRental = newRentalCart.some(item => item.product.itemType !== 'accessory');
      if (!hasBaseRental) return calculatePrice('single', cartItem.product.id, newRentalForm.duration, 1);
      const isUrbanBike = newRentalCart.some(({ product }) => product.itemType !== 'accessory' && (product.category === 'Urbanas'
        || product.id.includes('urbana') || product.name.toLowerCase().includes('urbana')));
      const comboHasBasket = newRentalCart.some(({ product }) => product.components?.some((component: ComboComponent) => {
        const componentItem = inventory.find(item => item.id === component.inventoryItemId);
        return componentItem?.id.includes('canasta') || componentItem?.name.toLowerCase().includes('canasta');
      }));
      return getAccessoryAddonUnitPrice(cartItem.product, newRentalForm.duration, { isUrbanBike, comboHasBasket });
    }
    const isCombo = cartItem.product.components !== undefined;
    return calculatePrice(isCombo ? 'combo' : 'single', cartItem.product.id, newRentalForm.duration, 1);
  };

  const getCartTotal = (): number | null => {
    let total = 0;
    for (const item of newRentalCart) {
      const unitPrice = getCartLineUnitPrice(item);
      if (unitPrice === null) return null;
      total += unitPrice * item.quantity;
    }
    return total;
  };

  const wizardBikesAndCombos = useMemo(() => {
    const bList = inventory.filter(i => i.active && (i.itemType === 'bike'
      ? i.availableForRental
      : !isFreeTime && isEligibleRentalAddon(i, combos))
      && (!isFreeTime || (i.store === undefined || i.store === 'all' || i.store === newRentalStore)));
    const cList = isFreeTime ? [] : combos.filter(c => c.active && c.availableForRental);
    const categoryOrder = new Map(bikeCategories.map((category, index) => [category, index]));
    const combined: Array<(InventoryItem & { type: 'single' }) | (ComboProduct & { type: 'combo' })> = [
      ...bList.map(b => ({ ...b, type: 'single' as const })),
      ...cList.map(c => ({ ...c, type: 'combo' as const }))
    ].sort((a, b) => {
      const order = (item: typeof a) => item.type === 'combo'
        ? 2
        : item.itemType === 'accessory'
          ? 3
          : 1;
      const groupOrder = order(a) - order(b);
      if (groupOrder !== 0) return groupOrder;
      if (a.type === 'single' && b.type === 'single' && a.itemType === 'bike' && b.itemType === 'bike') {
        return (categoryOrder.get(a.category || '') ?? Number.MAX_SAFE_INTEGER) - (categoryOrder.get(b.category || '') ?? Number.MAX_SAFE_INTEGER)
          || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });

    return combined.filter(item => {
      const matchesSearch = item.name.toLowerCase().includes(wizardSearch.toLowerCase());
      const matchesCat = wizardCategory === 'all' || item.category === wizardCategory;
      return matchesSearch && matchesCat;
    });
  }, [inventory, combos, wizardSearch, wizardCategory, bikeCategories, newRentalForm.duration, newRentalStore, isFreeTime]);

  const wizardAvailability = useMemo(() => {
    const stockByItemAndSize = new Map<string, number>();
    for (const item of inventory) {
      const sizes = item.hasWheelSizes ? item.wheelSizes || [] : [{ size: '' }];
      for (const wheel of sizes) {
        stockByItemAndSize.set(`${item.id}::${wheel.size}`, isFreeTime
          ? Math.max(0, Number(item.hasWheelSizes ? ('stock' in wheel ? wheel.stock : 0) : item.stock) || 0)
          : getAvailableStockForInterval({
          inventory, combos, rentals, itemId: item.id, wheelSize: wheel.size || undefined,
          date: newRentalForm.date, pickupTime: newRentalForm.pickupTime, duration: newRentalForm.duration,
          includePendingReservations: true,
        }));
      }
    }
    const comboReports = new Map(combos.map(combo => [combo.id, getComboAvailabilityDiagnostics({
      inventory, combos, rentals, combo, date: newRentalForm.date,
      pickupTime: newRentalForm.pickupTime, duration: newRentalForm.duration,
      includePendingReservations: true,
    })]));
    return { stockByItemAndSize, comboReports };
  }, [inventory, combos, rentals, newRentalForm.date, newRentalForm.pickupTime, newRentalForm.duration, isFreeTime]);

  const getWizardSlotStock = (itemId: string, wheelSize?: string) => {
    if (wheelSize !== undefined) return wizardAvailability.stockByItemAndSize.get(`${itemId}::${wheelSize}`) || 0;
    const item = inventory.find(candidate => candidate.id === itemId);
    if (!item?.hasWheelSizes) return wizardAvailability.stockByItemAndSize.get(`${itemId}::`) || 0;
    return (item.wheelSizes || []).reduce((sum, wheel) => sum + (wizardAvailability.stockByItemAndSize.get(`${itemId}::${wheel.size}`) || 0), 0);
  };

  const custodyUnits = newRentalCart.filter(line => line.product.itemType === 'bike' || Array.isArray(line.product.components))
    .flatMap(line => Array.from({ length: line.quantity }, (_, i) => ({
      key: JSON.stringify([line.product.id, line.selectedWheelSize, line.componentSelections, i]),
      label: line.product.name + (line.selectedWheelSize ? ' · Aro ' + line.selectedWheelSize : ''),
    })));

  const setRentalFreeTimeMode = (enabled: boolean) => {
    if (enabled && newRentalFlow !== 'immediate') return;
    if (enabled && newRentalCart.length > 0) {
      const compatible = newRentalCart.every(item => item.product.itemType === 'bike' && item.product.components === undefined);
      if (!compatible) {
        alert('Tiempo Libre admite bicicletas individuales. Retira los otros productos para continuar.');
        return;
      }
    }
    setIsFreeTime(enabled);
    if (enabled) setWizardCategory('all');
  };

  const renderFreeTimeModeToggle = () => newRentalFlow === 'immediate' ? (
    <div className="space-y-2 rounded-xl border border-amber-400/25 bg-amber-400/5 p-3">
      <label className="flex cursor-pointer items-start gap-2.5 text-xs font-black text-white">
        <input
          type="checkbox"
          aria-label="Tiempo Libre — calcular según el tiempo utilizado"
          checked={isFreeTime}
          onChange={event => setRentalFreeTimeMode(event.target.checked)}
          className="mt-0.5 rounded border-white/20 bg-black/35 text-brand-yellow focus:ring-brand-yellow"
        />
        <span>Tiempo Libre — calcular según el tiempo utilizado</span>
      </label>
      {isFreeTime && <p className="pl-6 text-[10px] leading-relaxed text-amber-100/80">Se liquida al devolver. La hora de salida la registra el servidor al confirmar la entrega. Cada bicicleta tiene su propio cronómetro.</p>}
    </div>
  ) : null;

  const openCustomerPicker = (target: 'wizard' | 'link', initialSearch = '') => {
    setCustomerPickerTarget(target);
    setCustomerPickerInitialSearch(initialSearch);
    setCustomerPickerOpen(true);
  };

  const selectCustomerFromPicker = (customer: typeof customers[number]) => {
    if (customerPickerTarget === 'wizard') {
      setNewRentalSelectedCustomerId(customer.id);
      setNewRentalCustomerMode('existing');
      setNewRentalQuickPhone(customer.phone || '');
      setNewRentalQuickName(customer.name || '');
    } else {
      setLinkCustomerId(customer.id);
      setLinkCustomerMode('existing');
    }
  };

  const addToCart = (product: any, isCombo = false) => {
    if (isFreeTime) {
      if (isCombo || product.itemType !== 'bike') { alert('Tiempo Libre se inicia con una bicicleta individual.'); return; }
    }
    let size = '';
    if (!isCombo && product.hasWheelSizes && product.wheelSizes) {
      size = selectedSizes[product.id] || product.wheelSizes.find((w: any) => w.stock > 0)?.size || '';
      if (!size) {
        alert('No hay tallas/aros disponibles para este producto.');
        return;
      }
    }

    const componentSelections: any[] = [];
    if (isCombo && product.components) {
      product.components.forEach((comp: any) => {
        const inventoryItem = inventory.find(inv => inv.id === comp.inventoryItemId);
        if (inventoryItem?.hasWheelSizes && inventoryItem.wheelSizes) {
          const compSize = selectedSizes[`${product.id}_${comp.inventoryItemId}`] || 
                           inventoryItem.wheelSizes.find(w => w.stock > 0)?.size || '';
          componentSelections.push({
            inventoryItemId: comp.inventoryItemId,
            wheelSize: compSize
          });
        } else {
          componentSelections.push({
            inventoryItemId: comp.inventoryItemId
          });
        }
      });
    }

    const existingIdx = newRentalCart.findIndex(item => 
      item.product.id === product.id && 
      item.selectedWheelSize === size &&
      JSON.stringify(item.componentSelections || []) === JSON.stringify(componentSelections)
    );

    if (existingIdx >= 0) {
      const cartCopy = [...newRentalCart];
      cartCopy[existingIdx].quantity += 1;
      setNewRentalCart(cartCopy);
    } else {
      setNewRentalCart([...newRentalCart, {
        product,
        quantity: 1,
        selectedWheelSize: size,
        componentSelections
      }]);
    }
  };

  const handleWizardSubmit = async () => {
    if (manualCreateLockRef.current) return;
    const customerMode = newRentalFlow === 'immediate'
      ? (newRentalSelectedCustomerId ? 'existing' : 'pending')
      : newRentalCustomerMode;
    let finalCustomer: any = null;
    if (customerMode === 'existing') {
      finalCustomer = customers.find(c => c.id === newRentalSelectedCustomerId);
      if (!finalCustomer) { alert('Por favor selecciona un cliente registrado.'); return; }
    } else if (customerMode === 'new') {
      const customer = newRentalCustomerData;
      if (!customer.name.trim() || !customer.phone.trim() || (customer.ci.trim() && customer.ci.trim().length < 3)) {
        alert('Ingresa un nombre y teléfono válidos. El CI es opcional si todavía no está disponible.');
        return;
      }
      finalCustomer = {
        name: customer.name.trim(), phone: customer.phone.trim(), ci: customer.ci.trim(),
        email: customer.email.trim(), nacionalidad: customer.nacionalidad.trim(),
        departamento: customer.departamento.trim(), comoNosConociste: customer.comoNosConociste.trim(),
      };
    }
    if (newRentalCart.length === 0) { alert('El carrito del alquiler está vacío.'); return; }

    if (newRentalFlow === 'immediate' && !newRentalSelectedCustomerId) {
      const phoneDigits = newRentalQuickPhone.replace(/\D/g, '');
      if (phoneDigits.length < 7 || phoneDigits.length > 15) {
        alert('Ingresa un teléfono válido de 7 a 15 dígitos o selecciona un cliente existente.'); return;
      }
      if (customers.some(customer => comparePhones(customer.phone, newRentalQuickPhone))) {
        openCustomerPicker('wizard', newRentalQuickPhone.trim());
        return;
      }
    }

    if (customerMode === 'new') {
      const normalizedCI = (value: string) => value.trim().toLocaleUpperCase().replace(/[\s.-]/g, '');
      const duplicate = customers.find(customer =>
        comparePhones(customer.phone, finalCustomer.phone)
        || (finalCustomer.ci && normalizedCI(customer.ci || '') === normalizedCI(finalCustomer.ci)));
      if (duplicate) {
        const useExisting = window.confirm(`Ya existe una ficha que coincide por teléfono o CI (${duplicate.name}). ¿Quieres seleccionarla para este alquiler?`);
        if (useExisting) openCustomerPicker('wizard', finalCustomer.phone || finalCustomer.ci || '');
        return;
      }
    }

    const selectedCustomer = newRentalSelectedCustomerId
      ? customers.find(customer => customer.id === newRentalSelectedCustomerId)
      : undefined;
    const perBikeCustody = custodyUnits.length > 1
      ? custodyUnits.map(unit => {
        const document = unitDocuments[unit.key] || {type: 'pending' as const, note: ''};
        return document.type === 'digital' ? { type: 'pending' as const, note: document.note } : document;
      }) : undefined;
    const digitalUnits = newRentalFlow === 'immediate' && custodyUnits.length > 1
      ? custodyUnits.map((unit, index) => ({ unit, index })).filter(({ unit }) => unitDocuments[unit.key]?.type === 'digital') : [];
    if (digitalUnits.some(({ unit }) => !unitDocumentFiles[unit.key])) {
      alert('Adjunta una fotografía para cada documento digital seleccionado.'); return;
    }
    const needsPrivateDocument = newRentalDocumentType === 'digital';
    if (needsPrivateDocument && !selectedCustomer) {
      alert('La identificación digital debe estar guardada en los archivos privados de un cliente existente.'); return;
    }

    if (isFreeTime) {
      const item = newRentalCart[0];
      if (newRentalFlow !== 'immediate' || !item || newRentalCart.some(line => line.product.itemType !== 'bike' || line.product.components !== undefined)) {
        alert('Tiempo Libre requiere bicicletas individuales y una entrega inmediata.'); return;
      }
      const customerPhone = newRentalQuickPhone.trim();
      const store = newRentalStore || (adminProfile?.store && adminProfile.store !== 'all' ? adminProfile.store : String(item.product.store || 'Cochabamba'));
      if (item.product.store && item.product.store !== 'all' && item.product.store !== store) {
        alert('La sucursal seleccionada no coincide con la sucursal de esta bicicleta.'); return;
      }
      const draft = {
        bikes: newRentalCart.flatMap(line => Array.from({ length: line.quantity }, () => ({
          itemId: line.product.id,
          ...(line.selectedWheelSize ? { wheelSize: line.selectedWheelSize } : {}),
        }))),
        store,
        ...(selectedCustomer ? { customerId: selectedCustomer.id } : {}),
        ...(!selectedCustomer ? { quickPhone: customerPhone } : {}),
        ...(!selectedCustomer && newRentalQuickName.trim() ? { customerName: newRentalQuickName.trim() } : {}),
        documentCustodyType: needsPrivateDocument ? 'digital' as const : newRentalDocumentType === 'fisico' ? 'physical' as const : 'pending' as const,
        ...(perBikeCustody ? { unitCustody: perBikeCustody } : {}),
        ...(newRentalDocumentCustody.trim() ? { documentCustodyNote: newRentalDocumentCustody.trim() } : {}),
      };
      manualCreateLockRef.current = true;
      setCreatingManualRental(true);
      try {
        const fingerprint = JSON.stringify(draft);
        const key = 'briz_free_time_start_pending';
        const saved = JSON.parse(sessionStorage.getItem(key) || 'null') as { fingerprint?: string; key?: string } | null;
        const idempotencyKey = saved?.fingerprint === fingerprint && saved.key ? saved.key : `ft_${crypto.randomUUID().replaceAll('-', '')}`;
        sessionStorage.setItem(key, JSON.stringify({ fingerprint, key: idempotencyKey }));
        const result = await startFreeTimeRental({ ...draft, idempotencyKey });
        for (const { unit, index } of digitalUnits) {
          const rentalId = result.sessionIds?.[index] || (index === 0 ? result.sessionId : '');
          if (!rentalId) throw new Error('La operación fue creada, pero no se encontró la bicicleta para adjuntar su documento. Reintenta sin cambiar los datos.');
          try { await uploadRentalCustodyDocument(rentalId, unitDocumentFiles[unit.key]); }
          catch (error) { throw new Error(`El grupo ${result.reservationCode} ya fue creado. No se guardó el documento de la bicicleta ${index + 1}: ${error instanceof Error ? error.message : 'error de carga'}. Corrige el archivo y reintenta sin cambiar la operación.`); }
        }
        sessionStorage.removeItem(key);
        setNewRentalModalOpen(false);
        if (!selectedCustomer) {
          setPendingCustomerLinkCode(result.reservationCode);
          setLinkCustomerMode('existing'); setLinkCustomerId('');
          setLinkCustomerData({ name: '', phone: customerPhone, ci: '', email: '', nacionalidad: '', departamento: '' }); setLinkCustomerError('');
        } else alert(`Bicicleta entregada en Tiempo Libre. Código: ${result.reservationCode}`);
      } catch (error) {
        alert(error instanceof Error ? error.message : 'No se pudo iniciar Tiempo Libre. Reintenta sin cambiar los datos para conservar la operación idempotente.');
      } finally {
        manualCreateLockRef.current = false;
        setCreatingManualRental(false);
      }
      return;
    }

    const rentalCartItems = newRentalCart.filter(item => item.product.itemType !== 'accessory');
    const accessoryCartItems = newRentalCart.filter(item => item.product.itemType === 'accessory');
    if (rentalCartItems.length === 0 && accessoryCartItems.length === 0) {
      alert('Agrega al menos una bicicleta, un combo o un accesorio al alquiler.');
      return;
    }

    const hasOnlyAccessories = rentalCartItems.length === 0 && accessoryCartItems.length > 0;
    if (hasOnlyAccessories) {
      const dur = newRentalForm.duration.toLowerCase();
      if (dur.includes('semana') || dur.includes('mes')) {
        alert('El alquiler individual de accesorios no admite modalidad semanal ni mensual (máximo 24 horas).');
        return;
      }
    }

    const lines = rentalCartItems.length > 0
      ? rentalCartItems.map(item => ({
          productId: item.product.id,
          productType: (item.product.components !== undefined ? 'combo' : 'single') as 'combo' | 'single',
          quantity: item.quantity,
          ...(item.selectedWheelSize ? { wheelSize: item.selectedWheelSize } : {}),
          ...(item.componentSelections?.length ? { componentSelections: item.componentSelections } : {}),
        }))
      : accessoryCartItems.map(item => ({
          productId: item.product.id,
          productType: 'single' as const,
          quantity: item.quantity,
        }));
    const accessories = rentalCartItems.length > 0
      ? accessoryCartItems.map(item => ({ itemId: item.product.id, quantity: item.quantity }))
      : [];
    const paymentMethod: 'QR' | 'Transferencia' | 'Efectivo' = newRentalForm.paymentMethod.toLowerCase().includes('qr')
      ? 'QR' : newRentalForm.paymentMethod.toLowerCase().includes('transfer') ? 'Transferencia' : 'Efectivo';
    const adminCustomer = customerMode === 'pending' ? undefined : {
      ...(customerMode === 'existing' ? { id: finalCustomer.id } : {}),
      name: finalCustomer.name, phone: finalCustomer.phone, ci: finalCustomer.ci,
      email: finalCustomer.email || '', nacionalidad: finalCustomer.nacionalidad || '',
      departamento: finalCustomer.departamento || '', comoNosConociste: finalCustomer.comoNosConociste || '',
    };
    const docNotes = newRentalDocumentType === 'fisico'
      ? `[DOCUMENTO EN CUSTODIA]: ${newRentalDocumentCustody.trim() || 'CI/Documento físico retenido en mostrador'}`
      : newRentalDocumentType === 'digital'
        ? '[DOCUMENTO DIGITAL]: Verificado en perfil privado'
        : '[DOCUMENTO PENDIENTE]: Cliente presentará al retirar';
    const combinedNotes = [docNotes, newRentalForm.notes.trim()].filter(Boolean).join('\n');

    const booking = {
      adminManual: true,
      adminImmediateWalkIn: newRentalFlow === 'immediate',
      ...(adminCustomer ? { adminCustomer } : { adminCustomerPending: true }),
      ...(newRentalFlow === 'immediate' && !adminCustomer ? {
        adminCustomerPhone: newRentalQuickPhone.trim(),
        ...(newRentalQuickName.trim() ? { adminCustomerName: newRentalQuickName.trim() } : {}),
      } : {}),
      ...(newRentalFlow === 'immediate' ? {
        adminDocumentCustodyType: needsPrivateDocument ? 'digital' : newRentalDocumentType === 'fisico' ? 'physical' : 'pending',
        ...(perBikeCustody ? { adminUnitCustody: perBikeCustody } : {}),
        ...(newRentalDocumentCustody.trim() ? { adminDocumentCustodyNote: newRentalDocumentCustody.trim() } : {}),
      } : {}),
      adminNotes: combinedNotes,
      adminPaymentStatus: newRentalForm.paymentStatus,
      adminDeliveryService: newRentalForm.deliveryService,
      adminPickupService: newRentalForm.pickupService,
      adminMapsLink: newRentalForm.mapsLink,
      lines,
      accessories,
      date: newRentalForm.date,
      pickupTime: newRentalForm.pickupTime,
      duration: newRentalForm.duration,
      paymentMethod,
    };

    manualCreateLockRef.current = true;
    setCreatingManualRental(true);
    try {
      const fingerprint = JSON.stringify(booking);
      const storageKey = 'briz_admin_checkout_idempotency';
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as { fingerprint?: string; key?: string; paymentActualAt?: string } | null;
      const idempotencyKey = saved?.fingerprint === fingerprint && saved.key ? saved.key : `admin_${crypto.randomUUID()}`;
      const paymentActualAt = saved?.fingerprint === fingerprint && saved.paymentActualAt ? saved.paymentActualAt : new Date().toISOString();
      sessionStorage.setItem(storageKey, JSON.stringify({ fingerprint, key: idempotencyKey, paymentActualAt }));
      const result = await createRentalGroup({ ...booking, idempotencyKey });
      for (const { unit, index } of digitalUnits) {
        const rentalId = result.rentalIds[index];
        if (!rentalId) throw new Error('La reserva fue creada, pero no se encontró la bicicleta para adjuntar su documento. Reintenta sin cambiar los datos.');
        try { await uploadRentalCustodyDocument(rentalId, unitDocumentFiles[unit.key]); }
        catch (error) { throw new Error(`La reserva ${result.reservationCode} ya fue creada. No se guardó el documento de la bicicleta ${index + 1}: ${error instanceof Error ? error.message : 'error de carga'}. Corrige el archivo y reintenta sin cambiar la operación.`); }
      }

      if (newRentalForm.paymentStatus === 'paid') {
        await recordRentalPaymentMovement({
          rentalIds: result.rentalIds,
          type: 'receipt',
          amount: result.total,
          method: paymentMethod,
          actualAt: paymentActualAt,
          idempotencyKey: `initial_${idempotencyKey}`,
          ...(paymentMethod !== 'Efectivo' ? { confirmedReceived: true } : {}),
          reason: 'Pago recibido al registrar el alquiler',
        });
      }
      
      if (newRentalFlow === 'immediate') {
        // Flow A: Immediate walk-in -> confirm and deliver simultaneously
        await runAdminRentalAction('confirm', result.rentalIds);
        await runAdminRentalAction('deliver', result.rentalIds);
        sessionStorage.removeItem(storageKey);
        if (customerMode === 'pending') {
          setPendingCustomerLinkCode(result.reservationCode);
          setLinkCustomerMode('existing');
          setLinkCustomerId('');
          setLinkCustomerData({ name: '', phone: '', ci: '', email: '', nacionalidad: '', departamento: '' });
          setLinkCustomerError('');
        } else {
          alert(`¡Alquiler registrado y entregado al cliente con éxito!\nCódigo de reserva: ${result.reservationCode}\nLas unidades quedaron marcadas como entregadas.`);
        }
      } else {
        // Flow B: Future booking -> confirm if requested, but DO NOT deliver
        if (newRentalForm.status === 'confirmed') {
          await runAdminRentalAction('confirm', result.rentalIds);
        }
        sessionStorage.removeItem(storageKey);
        alert(`¡Reserva administrativa registrada con éxito!\nCódigo: ${result.reservationCode}\n(La bicicleta permanecerá en tienda hasta su entrega futura).`);
      }
      setNewRentalModalOpen(false);
    } catch (error) {
      console.error('Error creating manual rental:', error);
      alert(error instanceof Error ? error.message : 'Ocurrió un error al crear el alquiler.');
    } finally {
      manualCreateLockRef.current = false;
      setCreatingManualRental(false);
    }
  };
  const renderStep1 = () => {
    const cartCount = newRentalCart.reduce((sum, item) => sum + item.quantity, 0);
    const cartTotal = getCartTotal();
    const freeTimeStores = [...new Set(inventory.filter(item => item.itemType === 'bike' && item.active && item.availableForRental)
      .map(item => item.store && item.store !== 'all' ? item.store : 'Cochabamba'))].sort();
    return (
      <div className={`grid min-h-0 grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-4 font-sans text-white ${newRentalFlow === 'immediate' ? 'h-full' : 'h-full'}`}>
        {newRentalFlow === 'immediate' && (
          <button type="button" onClick={() => setMobileCartOpen(open => !open)} aria-expanded={mobileCartOpen} className="lg:hidden col-span-full flex items-center justify-between rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-3 text-left">
            <span className="text-xs font-black uppercase text-emerald-100">{mobileCartOpen ? 'Volver al catálogo' : `Resumen · ${cartCount} producto(s)`}</span>
            <span className="text-sm font-black text-brand-yellow">{isFreeTime ? 'Liquidar al retorno' : cartTotal === null ? 'Tarifa pendiente' : `Bs. ${cartTotal}`}</span>
          </button>
        )}
        {/* Left Side: Product selection grid */}
        <div className={`lg:col-span-2 flex min-h-0 flex-col space-y-3 overflow-hidden ${newRentalFlow === 'immediate' && mobileCartOpen ? 'hidden lg:flex' : 'flex'}`}>
          {isFreeTime && <label className="block space-y-1 text-[10px] font-black uppercase text-white/60">Sucursal
            <select aria-label="Sucursal de Tiempo Libre" value={newRentalStore} onChange={event => setNewRentalStore(event.target.value)} disabled={!!adminProfile?.store && adminProfile.store !== 'all'} className="h-10 w-full rounded-xl border border-white/10 bg-black/35 px-3 text-xs font-bold text-white">
              {freeTimeStores.map(store => <option key={store} value={store} className="bg-brand-charcoal text-white">{store}</option>)}
            </select>
          </label>}
          <div className="flex gap-2 shrink-0">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
              <Input
                placeholder="Buscar bicicleta, combo o accesorio..."
                value={wizardSearch}
                onChange={e => setWizardSearch(e.target.value)}
                className="pl-9 bg-black/35 border-white/10 h-10 rounded-xl text-xs font-bold text-white focus-visible:ring-brand-yellow"
              />
            </div>
            <select
              value={wizardCategory}
              onChange={e => setWizardCategory(e.target.value)}
              className="bg-black/35 border border-white/10 rounded-xl px-3 py-2 text-xs font-bold text-white focus:border-brand-yellow outline-none"
            >
              <option value="all" className="bg-brand-charcoal text-white">Todas las Categorías</option>
              {bikeCategories.map((cat: string) => (
                <option key={cat} value={cat} className="bg-brand-charcoal text-white">{cat}</option>
              ))}
            </select>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 grid grid-cols-1 md:grid-cols-2 gap-3 pb-3">
            {wizardBikesAndCombos.map(rawItem => {
              const item = rawItem;
              const isCombo = item.type === 'combo';
              const imgUrl = item.imageUrl || '/images/placeholder_bike.png';

              let stock = 0;
              let availabilityReason = '';
              let comboReport: ComboAvailabilityReport | null = null;
              if (!isCombo) {
                if (item.hasWheelSizes && item.wheelSizes) {
                  const selectedSize = selectedSizes[item.id];
                  stock = selectedSize
                    ? getWizardSlotStock(item.id, selectedSize)
                    : item.wheelSizes.reduce((sum: number, wheel) => sum + getWizardSlotStock(item.id, wheel.size), 0);
                } else {
                  stock = getWizardSlotStock(item.id);
                }
                if (stock === 0) {
                  const shelfStock = item.hasWheelSizes
                    ? (item.wheelSizes || []).filter((wheel) => !selectedSizes[item.id] || wheel.size === selectedSizes[item.id]).reduce((sum: number, wheel) => sum + Number(wheel.stock || 0), 0)
                    : Number(item.stock || 0);
                  availabilityReason = shelfStock > 0
                    ? 'Sin disponibilidad para el horario consultado'
                    : Number(item.maintenanceStock || 0) > 0
                      ? 'Sin stock disponible; unidades registradas en taller'
                      : 'Sin stock físico disponible';
                }
              } else {
                comboReport = wizardAvailability.comboReports.get(item.id) || null;
                if (!comboReport) return null;
                stock = comboReport.available;
                availabilityReason = comboReport.bottleneckReason;
                const selectedCapacities = comboReport.components.map(component => {
                  const componentInventory = component.resolvedItemId
                    ? inventory.find(candidate => candidate.id === component.resolvedItemId)
                    : undefined;
                  const selectionKey = `${item.id}_${component.inventoryItemId}`;
                  const selectedWheelSize = selectedSizes[selectionKey];
                  if (!componentInventory || !componentInventory.hasWheelSizes || !selectedWheelSize) return component.capacity;
                  const availableAtSelection = getWizardSlotStock(componentInventory.id, selectedWheelSize);
                  return Math.floor(availableAtSelection / Math.max(1, component.requiredQuantity));
                });
                if (selectedCapacities.length > 0) stock = Math.min(stock, ...selectedCapacities);
                if (stock === 0 && comboReport.components.some(component => component.resolvedItemId && selectedSizes[`${item.id}_${component.inventoryItemId}`])) {
                  availabilityReason = comboReport.components.find(component => component.resolvedItemId && selectedSizes[`${item.id}_${component.inventoryItemId}`]
                    && selectedCapacities[comboReport!.components.indexOf(component)] === 0)?.reasonMessage
                    || 'Sin disponibilidad para el horario consultado y la configuración seleccionada';
                }
              }

              const itemWheelSizes = item.type === 'single' && item.hasWheelSizes ? item.wheelSizes || [] : [];
              const cardSizeKey = item.id;
              const activeSize = selectedSizes[cardSizeKey] || itemWheelSizes.find(wheel => getWizardSlotStock(item.id, wheel.size) > 0)?.size || '';

              return (
                <div key={item.id} data-testid={`rental-catalog-card-${item.id}`} className="bg-black/20 border border-white/5 rounded-2xl p-4 flex flex-col justify-between hover:border-brand-yellow/30 transition-all">
                  <div className="space-y-2">
                        <span className="text-[9px] font-black uppercase text-brand-yellow-vibrant tracking-widest">{item.type === 'combo' ? 'Combinada' : item.itemType === 'accessory' ? 'Accesorio de alquiler' : item.category || 'Bicicleta'}</span>
                    <div className="aspect-[4/3] rounded-xl overflow-hidden bg-black/35 relative">
                      <img src={imgUrl} alt={item.name} className="w-full h-full object-cover" />
                      {stock === 0 && (
                        <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                          <span className="text-red-500 text-xs font-black uppercase tracking-wider">Agotado</span>
                        </div>
                      )}
                    </div>
                    <div>
                      <h4 className="text-sm font-black text-white">{item.name}</h4>
                    <p className="text-[10px] text-white/60 mt-0.5 line-clamp-2">{item.description || item.details || (isCombo ? 'Conjunto de productos configurado para alquiler.' : 'Producto disponible para alquiler.')}</p>
                    {item.type === 'combo' && item.components.length > 0 && (
                      <p className="text-[10px] text-white/60 mt-1 line-clamp-2">
                        Incluye: {item.components.map((component) => {
                          const componentItem = inventory.find(candidate => candidate.id === component.inventoryItemId);
                          return `${componentItem?.name || `Componente sin vincular (${component.inventoryItemId})`} × ${component.quantity}`;
                        }).join(' · ')}
                      </p>
                    )}
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-white/5 space-y-3">
                    <div className="flex justify-between items-center text-[10px] font-bold text-white/50">
                      <span>Stock disponible:</span>
                      <span className={stock > 0 ? 'text-green-300' : 'text-red-300'}>{stock} uds.</span>
                    </div>
                    {stock === 0 && <p role="status" className="text-[10px] font-semibold text-amber-200">{availabilityReason || 'Sin disponibilidad para el horario consultado'}</p>}
                    {stock > 0 && item.type === 'single' && item.itemType === 'accessory' ? (
                      <div className="text-right text-[10px] font-bold text-brand-yellow">
                        <p>Individual: {(() => {
                          const price = calculatePrice('single', item.id, newRentalForm.duration, 1);
                          return price > 0 || (item.id !== 'acc_remolque_mascotas' && !('individualRentalRates' in item))
                            ? `Bs. ${price}` : 'Pendiente de configurar';
                        })()}</p>
                        <p className="text-white/60">Como adicional: {getAccessoryAddonUnitPrice(item, newRentalForm.duration) === null ? 'tarifa pendiente' : `Bs. ${getAccessoryAddonUnitPrice(item, newRentalForm.duration)}`}</p>
                      </div>
                    ) : stock > 0 ? <p className="text-right text-[10px] font-bold text-brand-yellow">{isFreeTime ? 'Tarifa liquidada al devolver' : `Desde Bs. ${calculatePrice(isCombo ? 'combo' : 'single', item.id, newRentalForm.duration, 1)}`}</p> : null}

                    {itemWheelSizes.length > 0 && (
                      <div className="space-y-1">
                        <label className="text-[9px] text-white/30 font-bold uppercase tracking-wider">Seleccionar Aro</label>
                        <select
                          value={activeSize}
                          onChange={e => setSelectedSizes({ ...selectedSizes, [cardSizeKey]: e.target.value })}
                          className="w-full bg-black/35 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-bold text-white outline-none focus:border-brand-yellow"
                        >
                          {itemWheelSizes.map((w) => {
                            const wheelAvailable = getWizardSlotStock(item.id, w.size);
                            return <option key={w.size} value={w.size} disabled={wheelAvailable <= 0} className="bg-brand-charcoal text-white">
                              Aro {w.size} ({wheelAvailable} disponibles)
                            </option>
                          })}
                        </select>
                      </div>
                    )}

                    {item.type === 'combo' && item.components.length > 0 && (
                      <div className="space-y-1">
                        <label className="text-[9px] text-white/30 font-bold uppercase tracking-wider">Configurar Componentes</label>
                        <div className="space-y-1">
                          {item.components.map((comp: any) => {
                            const invItem = inventory.find(i => i.id === comp.inventoryItemId);
                            if (!invItem?.hasWheelSizes || !invItem.wheelSizes) return null;
                            const comboCompKey = `${item.id}_${comp.inventoryItemId}`;
                            const compSize = selectedSizes[comboCompKey] || invItem.wheelSizes.find(w => getWizardSlotStock(invItem.id, w.size) > 0)?.size || '';
                            return (
                              <div key={comp.inventoryItemId} className="flex items-center justify-between gap-2 text-[10px]">
                                <span className="text-white/60 truncate max-w-[120px]">{invItem.name}:</span>
                                <select
                                  value={compSize}
                                  onChange={e => setSelectedSizes({ ...selectedSizes, [comboCompKey]: e.target.value })}
                                  className="bg-black/35 border border-white/10 rounded px-1.5 py-1 text-[10px] font-bold text-white outline-none"
                                >
                                  {invItem.wheelSizes.map((w) => {
                                    const wheelAvailable = getWizardSlotStock(invItem.id, w.size);
                                    return <option key={w.size} value={w.size} disabled={wheelAvailable <= 0} className="bg-brand-charcoal text-white">
                                      Aro {w.size} · {wheelAvailable} disponibles
                                    </option>
                                  })}
                                </select>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <Button
                      type="button"
                      disabled={stock === 0 || (isFreeTime && (isCombo || item.itemType !== 'bike' || newRentalCart.length > 0))}
                      onClick={() => addToCart(item, isCombo)}
                      className="w-full h-9 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black text-xs font-black uppercase rounded-xl cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" strokeWidth={3} /> Agregar
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Side: Cart Summary */}
        <div className={`min-h-0 bg-black/25 border border-white/5 rounded-2xl p-3 sm:p-4 flex flex-col overflow-hidden ${newRentalFlow === 'immediate' && !mobileCartOpen ? 'hidden lg:flex' : 'flex'} ${mobileCartOpen ? 'col-span-full h-full' : ''}`}>
          <div className="flex min-h-0 flex-1 flex-col">
            <h3 className="text-sm font-black uppercase tracking-wider border-b border-white/10 pb-2 mb-3 text-brand-yellow-vibrant">
              Resumen de Alquiler ({newRentalCart.reduce((s, c) => s + c.quantity, 0)})
            </h3>

            {newRentalCart.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-white/30 space-y-2">
                <ShoppingBag className="w-8 h-8 opacity-40" />
                <p className="text-xs font-black uppercase tracking-wider">Carrito Vacío</p>
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1 pb-4">
                {newRentalCart.map((item, idx) => {
                  const price = getCartLineUnitPrice(item);
                  return (
                    <div key={idx} data-testid="rental-cart-item" className="bg-white/5 border border-white/5 rounded-xl p-3 space-y-2">
                      <div className="flex justify-between items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <h5 className="text-xs font-black text-white truncate">{item.product.name}</h5>
                          {item.selectedWheelSize && (
                            <Badge className="bg-brand-yellow text-brand-black text-[9px] font-black rounded-md px-1 py-0 mt-0.5 border-0">
                              Aro {item.selectedWheelSize}
                            </Badge>
                          )}
                          {item.componentSelections && item.componentSelections.length > 0 && (
                            <div className="flex gap-1 flex-wrap mt-0.5">
                              {item.componentSelections.filter((cs: any) => cs.wheelSize).map((cs: any) => {
                                const subItem = inventory.find(i => i.id === cs.inventoryItemId);
                                return (
                                  <Badge key={cs.inventoryItemId} className="bg-white/10 text-white/80 text-[8px] font-bold rounded px-1 py-0 border-0">
                                    {subItem?.name}: Aro {cs.wheelSize}
                                  </Badge>
                                );
                              })}
                            </div>
                          )}
                        </div>
                        <button
                          aria-label={`Quitar ${item.product.name} del alquiler`}
                          onClick={() => {
                            const cartCopy = [...newRentalCart];
                            cartCopy.splice(idx, 1);
                            setNewRentalCart(cartCopy);
                          }}
                          className="text-red-400 hover:text-red-300 hover:bg-red-500/10 p-1 rounded-lg"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex justify-between items-center pt-1.5 border-t border-white/5">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            aria-label={`Reducir cantidad de ${item.product.name}`}
                            onClick={() => {
                              const cartCopy = [...newRentalCart];
                              if (cartCopy[idx].quantity > 1) {
                                cartCopy[idx].quantity -= 1;
                                setNewRentalCart(cartCopy);
                              }
                            }}
                            className="bg-white/5 text-white hover:bg-white/10 w-6 h-6 flex items-center justify-center rounded-lg"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="text-xs font-black text-white w-4 text-center">{item.quantity}</span>
                          <button
                            type="button"
                            aria-label={`Aumentar cantidad de ${item.product.name}`}
                            disabled={isFreeTime}
                            onClick={() => {
                              const cartCopy = [...newRentalCart];
                              cartCopy[idx].quantity += 1;
                              setNewRentalCart(cartCopy);
                            }}
                            className="bg-white/5 text-white hover:bg-white/10 w-6 h-6 flex items-center justify-center rounded-lg disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                        <span className="text-right text-xs font-black text-brand-yellow">
                          {isFreeTime ? 'Liquidar al retorno' : price === null ? 'Tarifa pendiente' : `Bs. ${price * item.quantity}`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="border-t border-white/10 pt-3 mt-2 space-y-3 shrink-0">
              {newRentalFlow === 'immediate' && (
                <div className="space-y-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[10px] font-black uppercase text-emerald-300">Atención inmediata</p>
                      <p className="text-[10px] text-white/50">Hoy · {newRentalForm.date}</p>
                    </div>
                    {!isFreeTime && <label className="space-y-1 text-[9px] font-bold uppercase text-white/50">
                      Hora
                      <input aria-label="Hora de retiro" type="time" value={newRentalForm.pickupTime} onChange={e => setNewRentalForm(prev => ({ ...prev, pickupTime: e.target.value }))} className="block h-9 rounded-lg border border-white/10 bg-black/35 px-2 text-xs font-bold text-white outline-none focus:border-brand-yellow" />
                    </label>}
                  </div>
                  {renderFreeTimeModeToggle()}
                  {!isFreeTime && <label className="block space-y-1 text-[9px] font-bold uppercase text-white/50">
                    Duración
                    <select aria-label="Duración de alquiler" value={newRentalForm.duration} onChange={e => setNewRentalForm(prev => ({ ...prev, duration: e.target.value }))} className="h-9 w-full rounded-lg border border-white/10 bg-black/35 px-2 text-xs font-bold text-white outline-none focus:border-brand-yellow">
                      {(newRentalCart.length > 0 && newRentalCart.every(item => item.product.itemType === 'accessory')
                        ? ['1 hora', '2 horas', '3 horas', '4 horas', '8 horas', '24 horas']
                        : ['1 hora', '2 horas', '3 horas', '4 horas', '8 horas', '24 horas', '1 semana', '1 mes']
                      ).map(duration => <option key={duration} value={duration} className="bg-brand-charcoal text-white">{duration}</option>)}
                    </select>
                  </label>}
                  <div className="space-y-2">
                    <p className="text-[9px] font-bold uppercase text-white/50">Custodia del documento</p>
                    <div className="grid grid-cols-3 gap-1">
                      {([
                        ['fisico', 'Físico'],
                        ['digital', 'Digital'],
                        ['pendiente', 'Pendiente'],
                      ] as const).map(([type, label]) => (
                        <button key={type} type="button" onClick={() => setNewRentalDocumentType(type)} aria-pressed={newRentalDocumentType === type} className={`rounded-lg border px-1 py-2 text-[9px] font-black uppercase ${newRentalDocumentType === type ? 'border-brand-yellow bg-brand-yellow/15 text-brand-yellow' : 'border-white/10 bg-black/20 text-white/60'}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                    {newRentalDocumentType !== 'digital' && (
                      <Input aria-label={newRentalDocumentType === 'fisico' ? 'Detalle de custodia física' : 'Observación de documento pendiente'} placeholder={newRentalDocumentType === 'fisico' ? 'Detalle de custodia (opcional)' : 'Observación (opcional)'} value={newRentalDocumentCustody} onChange={e => setNewRentalDocumentCustody(e.target.value)} className="h-9 border-white/10 bg-black/35 text-xs text-white" />
                    )}
                  </div>
                  <p className="text-[10px] text-emerald-200/70">El cliente puede registrarse al finalizar o después de la entrega.</p>
                </div>
              )}
              <div className="flex justify-between items-center text-sm font-black">
                <span>Total Estimado:</span>
                <span className="text-brand-yellow">{isFreeTime ? 'Liquidar al retorno' : cartTotal === null ? 'Tarifa pendiente' : `Bs. ${cartTotal}`}</span>
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  onClick={() => setNewRentalModalOpen(false)}
                  variant="ghost"
                  className="flex-1 h-10 border border-white/10 hover:bg-white/5 text-white font-bold rounded-xl text-xs uppercase cursor-pointer"
                >
                  Cancelar
                </Button>
                <Button
                  disabled={newRentalCart.length === 0 || cartTotal === null}
                  type="button"
                  onClick={() => { setMobileCartOpen(false); setNewRentalStep(2); }}
                  className="flex-1 h-10 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black font-black rounded-xl text-xs uppercase cursor-pointer"
                >
                  Siguiente
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderStep2 = () => {
    const isOnlyAccessories = newRentalCart.length > 0 && newRentalCart.every(item => item.product.itemType === 'accessory');
    const availableDurations = isOnlyAccessories
      ? ['1 hora', '2 horas', '3 horas', '4 horas', '8 horas', '24 horas']
      : ['1 hora', '2 horas', '3 horas', '4 horas', '8 horas', '24 horas', '1 semana', '1 mes'];

    return (
      <div className="space-y-4 font-sans text-white max-w-xl mx-auto py-4">
        {newRentalFlow === 'immediate' ? (
          <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 shrink-0">
              <Bike className="w-5 h-5" />
            </div>
            <div>
              <p className="font-black uppercase tracking-wide text-white">Modo Mostrador · Atención Inmediata</p>
              <p className="text-[11px] text-emerald-200/80 mt-0.5">
                El cliente está en el local. Al pulsar «Registrar y entregar», la orden se confirmará y marcará como entregada inmediatamente.
              </p>
            </div>
          </div>
        ) : (
          <div className="p-3.5 rounded-2xl bg-brand-yellow/10 border border-brand-yellow/30 text-brand-yellow text-xs flex items-center gap-3">
            <div className="p-2 rounded-xl bg-brand-yellow/20 text-brand-yellow shrink-0">
              <CalendarClock className="w-5 h-5" />
            </div>
            <div>
              <p className="font-black uppercase tracking-wide text-white">Modo Reserva Administrativa Futura</p>
              <p className="text-[11px] text-brand-yellow/80 mt-0.5">
                Reserva para otra fecha u hora. La bicicleta permanecerá en tienda y no se marcará como entregada hasta que el cliente retire físicamente.
              </p>
            </div>
          </div>
        )}

        <h3 className="text-base font-black uppercase tracking-wider text-brand-yellow-vibrant mb-2 text-center">
          Detalles de Tiempos, Pago y Servicios
        </h3>

        {renderFreeTimeModeToggle()}
        {isFreeTime ? <p className="rounded-xl border border-emerald-400/20 bg-emerald-400/5 p-3 text-xs text-emerald-100">No se envía una duración fija. El servidor registra la hora al confirmar la entrega y calcula la liquidación al devolver.</p> : <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1">
            <label className="text-[10px] text-white/40 font-bold uppercase">Fecha de Inicio</label>
            <input
              type="date"
              value={newRentalForm.date}
              onChange={e => setNewRentalForm({ ...newRentalForm, date: e.target.value })}
              className="w-full bg-black/35 border border-white/10 rounded-xl px-3 h-10 text-xs font-bold text-white focus:border-brand-yellow outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-white/40 font-bold uppercase">Hora de Retiro</label>
            <input
              type="time"
              value={newRentalForm.pickupTime}
              onChange={e => setNewRentalForm({ ...newRentalForm, pickupTime: e.target.value })}
              className="w-full bg-black/35 border border-white/10 rounded-xl px-3 h-10 text-xs font-bold text-white focus:border-brand-yellow outline-none"
            />
          </div>
        </div>}

        {!isFreeTime && <div className="space-y-1">
          <div className="flex justify-between items-center">
            <label className="text-[10px] text-white/40 font-bold uppercase">Duración de Alquiler</label>
            {isOnlyAccessories && (
              <span className="text-[9px] font-bold text-brand-yellow uppercase">
                Tarifa plana Bs. 20 (máx. 24h)
              </span>
            )}
          </div>
          <select
            value={newRentalForm.duration}
            onChange={e => setNewRentalForm({ ...newRentalForm, duration: e.target.value })}
            className="w-full bg-black/35 border border-white/10 rounded-xl px-3 h-10 text-xs font-bold text-white focus:border-brand-yellow outline-none"
          >
            {availableDurations.map(d => (
              <option key={d} value={d} className="bg-brand-charcoal text-white">{d}</option>
            ))}
          </select>
        </div>}

        {isFreeTime && <section className="space-y-3 rounded-2xl border border-amber-400/25 bg-amber-400/5 p-4" aria-label="Registro rápido del cliente">
          <div><h4 className="text-xs font-black uppercase text-amber-200">Registro rápido para entregar</h4><p className="mt-1 text-[11px] text-white/60">El teléfono queda asociado a esta sesión privada. Completa la ficha cuando tengas tiempo.</p></div>
          <Button type="button" variant="outline" onClick={() => openCustomerPicker('wizard')} className="h-10 w-full border-white/20 bg-black/30 font-bold text-white hover:bg-white/10 hover:text-white">
            {newRentalSelectedCustomerId ? 'Cambiar cliente seleccionado' : 'Seleccionar cliente de la lista'}
          </Button>
          {newRentalSelectedCustomerId && (() => { const customer = customers.find(candidate => candidate.id === newRentalSelectedCustomerId); return customer ? <div className="rounded-lg border border-white/10 bg-black/20 p-3 text-xs text-white"><strong>{customer.name}</strong><span className="ml-2 text-white/70">{customer.phone}</span><span className="ml-2 text-amber-200">{getCustomerOrigin(customer) === 'web' ? 'Cliente web' : getCustomerOrigin(customer) === 'manual' ? 'Registrado en tienda' : 'Origen no determinado'}</span><button type="button" className="ml-2 underline" onClick={() => { setNewRentalSelectedCustomerId(null); setNewRentalQuickPhone(''); setNewRentalQuickName(''); }}>Quitar</button></div> : null; })()}
          {!newRentalSelectedCustomerId && <div className="grid gap-2 sm:grid-cols-2">
            <Input aria-label="Teléfono del cliente para Tiempo Libre" inputMode="tel" autoComplete="tel" placeholder="Teléfono (obligatorio)" value={newRentalQuickPhone} onChange={event => setNewRentalQuickPhone(event.target.value)} className="border-white/10 bg-black/35 text-white" />
            <Input aria-label="Nombre del cliente para Tiempo Libre" placeholder="Nombre (opcional)" value={newRentalQuickName} onChange={event => setNewRentalQuickName(event.target.value)} className="border-white/10 bg-black/35 text-white" />
          </div>}
          {custodyUnits.length > 1 && <fieldset className="space-y-2 text-xs text-white">
            <legend className="font-bold">Custodia por bicicleta</legend>
            {custodyUnits.map((unit, index) => {
              const value = unitDocuments[unit.key] || { type: 'pending', note: '' };
              const setDocument = (patch: Partial<typeof value>) => setUnitDocuments(current => ({
                ...current, [unit.key]: { ...value, ...patch } as (typeof unitDocuments)[string],
              }));
              return <div key={unit.key} className="grid min-w-0 gap-1 sm:grid-cols-2">
                <label className="sm:col-span-2">{index + 1}. {unit.label}</label>
                <select aria-label={'Tipo de custodia bicicleta ' + (index + 1)} value={value.type}
                  onChange={event => setDocument({ type: event.target.value as (typeof unitDocuments)[string]['type'] })} className="min-w-0 rounded-lg bg-brand-charcoal p-2">
                  <option value="pending">Pendiente</option><option value="physical">Físico</option>
                  <option value="digital">Fotografía digital privada</option>
                  <option value="exception">Excepción justificada</option>
                </select>
                <Input aria-label={'Referencia de custodia bicicleta ' + (index + 1)}
                  placeholder={value.type === 'exception' ? 'Motivo de la excepción' : 'Referencia sin número de documento'}
                  maxLength={100} value={value.note} onChange={event => setDocument({ note: event.target.value })} />
                {value.type === 'digital' && <input aria-label={'Fotografía de documento bicicleta ' + (index + 1)} type="file" accept="image/jpeg,image/png,image/webp" className="max-w-full sm:col-span-2" onChange={event => {
                  const file = event.target.files?.[0];
                  setUnitDocumentFiles(current => { const next = { ...current }; if (file) next[unit.key] = file; else delete next[unit.key]; return next; });
                }} />}
              </div>;
            })}
          </fieldset>}
          <label className="block text-[10px] font-bold uppercase text-white/60">Referencia de custodia (no escribas el número de documento)
            <Input aria-label="Referencia de custodia del documento" maxLength={240} placeholder="Ej. carnet físico en sobre de caja" value={newRentalDocumentCustody} onChange={event => setNewRentalDocumentCustody(event.target.value)} className="mt-1 border-white/10 bg-black/35 text-white" />
          </label>
        </section>}

        {!isFreeTime && newRentalFlow === 'immediate' && custodyUnits.length > 1 && <fieldset className="space-y-2 rounded-2xl border border-white/10 p-4 text-xs text-white">
          <legend className="font-bold">Custodia por bicicleta</legend>
          {custodyUnits.map((unit, index) => {
            const value = unitDocuments[unit.key] || { type: 'pending', note: '' };
            return <div key={unit.key} className="grid min-w-0 gap-1 sm:grid-cols-2">
              <label className="sm:col-span-2">{index + 1}. {unit.label}</label>
              <select aria-label={'Tipo de custodia bicicleta ' + (index + 1)} value={value.type} className="min-w-0 rounded-lg bg-brand-charcoal p-2" onChange={event => setUnitDocuments(current => ({ ...current, [unit.key]: { ...value, type: event.target.value as (typeof unitDocuments)[string]['type'] } }))}>
                <option value="pending">Pendiente</option><option value="physical">Físico</option><option value="digital">Fotografía digital privada</option><option value="exception">Excepción justificada</option>
              </select>
              <Input aria-label={'Referencia de custodia bicicleta ' + (index + 1)} placeholder={value.type === 'exception' ? 'Motivo de la excepción' : 'Referencia sin número de documento'} maxLength={100} value={value.note} onChange={event => setUnitDocuments(current => ({ ...current, [unit.key]: { ...value, note: event.target.value } }))} />
              {value.type === 'digital' && <input aria-label={'Fotografía de documento bicicleta ' + (index + 1)} type="file" accept="image/jpeg,image/png,image/webp" className="max-w-full sm:col-span-2" onChange={event => {
                const file = event.target.files?.[0];
                setUnitDocumentFiles(current => { const next = { ...current }; if (file) next[unit.key] = file; else delete next[unit.key]; return next; });
              }} />}
            </div>;
          })}
        </fieldset>}

        {!isFreeTime && <div className="grid grid-cols-2 gap-3 pt-2">
          <label className="flex items-center gap-2 rounded-xl bg-black/25 p-3 text-xs font-bold text-white/70 cursor-pointer select-none border border-white/5 hover:border-white/10">
            <input
              type="checkbox"
              checked={newRentalForm.deliveryService}
              onChange={e => setNewRentalForm({ ...newRentalForm, deliveryService: e.target.checked })}
              className="rounded border-white/10 bg-black/35 text-brand-yellow focus:ring-0"
            />
            Entrega a domicilio
          </label>
          <label className="flex items-center gap-2 rounded-xl bg-black/25 p-3 text-xs font-bold text-white/70 cursor-pointer select-none border border-white/5 hover:border-white/10">
            <input
              type="checkbox"
              checked={newRentalForm.pickupService}
              onChange={e => setNewRentalForm({ ...newRentalForm, pickupService: e.target.checked })}
              className="rounded border-white/10 bg-black/35 text-brand-yellow focus:ring-0"
            />
            Recojo de retorno
          </label>
        </div>}

        {(newRentalForm.deliveryService || newRentalForm.pickupService) && (
          <div className="space-y-1">
            <label className="text-[10px] text-white/40 font-bold uppercase">Enlace Google Maps (Dirección)</label>
            <Input
              placeholder="Pegue el enlace de ubicación de Google Maps..."
              value={newRentalForm.mapsLink}
              onChange={e => setNewRentalForm({ ...newRentalForm, mapsLink: e.target.value })}
              className="h-10 rounded-xl bg-black/35 border-white/10 text-white text-xs font-bold"
            />
          </div>
        )}

        {!isFreeTime && <div className="grid grid-cols-3 gap-3 pt-2">
          <div className="space-y-1">
            <label className="text-[10px] text-white/40 font-bold uppercase">Método de Pago</label>
            <select
              value={newRentalForm.paymentMethod}
              onChange={e => setNewRentalForm({ ...newRentalForm, paymentMethod: e.target.value })}
              className="w-full bg-black/35 border border-white/10 rounded-xl px-3 h-10 text-xs font-bold text-white outline-none focus:border-brand-yellow"
            >
              <option value="efectivo" className="bg-brand-charcoal text-white">Efectivo</option>
              <option value="qr" className="bg-brand-charcoal text-white">QR</option>
              <option value="transferencia" className="bg-brand-charcoal text-white">Transferencia</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-white/40 font-bold uppercase">Estado de Pago</label>
            <select
              value={newRentalForm.paymentStatus}
              onChange={e => setNewRentalForm({ ...newRentalForm, paymentStatus: e.target.value as any })}
              className="w-full bg-black/35 border border-white/10 rounded-xl px-3 h-10 text-xs font-bold text-white outline-none focus:border-brand-yellow"
            >
              <option value="unpaid" className="bg-brand-charcoal text-white">No Pagado (Cobrar al retorno)</option>
              <option value="paid" className="bg-brand-charcoal text-white">Pagado (Abonado ahora)</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-white/40 font-bold uppercase">Estado Operativo</label>
            <select
              value={newRentalForm.status}
              onChange={e => setNewRentalForm({ ...newRentalForm, status: e.target.value as any })}
              className="w-full bg-black/35 border border-white/10 rounded-xl px-3 h-10 text-xs font-bold text-white outline-none focus:border-brand-yellow"
            >
              <option value="confirmed" className="bg-brand-charcoal text-white">Confirmado</option>
              <option value="pending" className="bg-brand-charcoal text-white">Pendiente</option>
            </select>
          </div>
        </div>}

        <div className="space-y-1">
          <label className="text-[10px] text-white/40 font-bold uppercase">Notas u Observaciones</label>
          <textarea
            placeholder="Escriba alguna nota sobre este alquiler manual..."
            value={newRentalForm.notes}
            onChange={e => setNewRentalForm({ ...newRentalForm, notes: e.target.value })}
            className="w-full bg-black/35 border border-white/10 rounded-xl p-3 h-20 text-xs font-bold text-white outline-none focus:border-brand-yellow resize-none"
          />
        </div>

        <div className="flex gap-2 pt-4">
          <Button
            onClick={() => setNewRentalStep(1)}
            variant="ghost"
            className="flex-1 h-10 border border-white/10 hover:bg-white/5 text-white font-bold rounded-xl text-xs uppercase cursor-pointer"
          >
            Atrás
          </Button>
          <Button
            onClick={() => setNewRentalStep(3)}
            className="flex-1 h-10 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black font-black rounded-xl text-xs uppercase cursor-pointer"
          >
            Siguiente
          </Button>
        </div>
      </div>
    );
  };

  const renderStep3 = () => {
    const isModeExisting = newRentalCustomerMode === 'existing';
    const isModePending = newRentalCustomerMode === 'pending';
    const selectedCustomer = customers.find(c => c.id === newRentalSelectedCustomerId);

    return (
      <div className="space-y-4 font-sans text-white max-w-xl mx-auto py-4">
        <h3 className="text-base font-black uppercase tracking-wider text-brand-yellow-vibrant mb-4 text-center">
          Asociar Cliente
        </h3>

        <div className={`grid ${newRentalFlow === 'immediate' ? 'grid-cols-3' : 'grid-cols-2'} p-1 bg-black/35 rounded-xl border border-white/5`}>
          <button
            type="button"
            onClick={() => setNewRentalCustomerMode('existing')}
            className={`py-2.5 text-xs font-black uppercase tracking-wider rounded-lg transition-all ${
              isModeExisting
                ? 'bg-brand-yellow text-brand-black shadow-md'
                : 'text-white/60 hover:text-white hover:bg-white/5'
            }`}
          >
            Cliente Registrado
          </button>
          <button
            type="button"
            onClick={() => setNewRentalCustomerMode('new')}
            className={`py-2.5 text-xs font-black uppercase tracking-wider rounded-lg transition-all ${
              !isModeExisting
                ? 'bg-brand-yellow text-brand-black shadow-md'
                : 'text-white/60 hover:text-white hover:bg-white/5'
            }`}
          >
            Nuevo Cliente
          </button>
          {newRentalFlow === 'immediate' && (
            <button type="button" onClick={() => setNewRentalCustomerMode('pending')} className={`py-2.5 px-1 text-[10px] font-black uppercase tracking-wider rounded-lg transition-all ${isModePending ? 'bg-brand-yellow text-brand-black shadow-md' : 'text-white/60 hover:text-white hover:bg-white/5'}`}>
              Cliente pendiente
            </button>
          )}
        </div>

        {isModePending ? (
          <div className="rounded-2xl border border-amber-400/30 bg-amber-400/10 p-4 text-sm text-amber-100">
            <p className="font-black">Atención inmediata sin registro previo</p>
            <p className="mt-1 text-xs text-amber-100/75">No se inventarán datos personales. El alquiler se registrará con su código y podrás asociar un cliente existente o completar uno después. Esta opción entrega las unidades al confirmar.</p>
          </div>
        ) : isModeExisting ? (
          <div className="space-y-4">
            <Button type="button" variant="outline" onClick={() => openCustomerPicker('wizard')} className="h-10 w-full border-white/20 bg-black/30 font-bold text-white hover:bg-white/10 hover:text-white">
              {selectedCustomer ? 'Cambiar cliente seleccionado' : 'Seleccionar cliente de la lista'}
            </Button>

            {selectedCustomer ? (
              <div className="bg-brand-yellow/5 border border-brand-yellow/20 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-black text-brand-yellow">{selectedCustomer.name}</h4>
                  <Badge className="bg-brand-yellow text-brand-black text-[9px] font-black rounded border-0">
                    {getCustomerOrigin(selectedCustomer) === 'web' ? 'Cliente web' : getCustomerOrigin(selectedCustomer) === 'manual' ? 'Registrado en tienda' : 'Origen no determinado'}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs text-white/70 font-sans">
                  <p><strong>Teléfono:</strong> {selectedCustomer.phone}</p>
                  <p><strong>Documento (CI):</strong> {selectedCustomer.ci}</p>
                  <p><strong>Nacionalidad:</strong> {selectedCustomer.nacionalidad || 'No definida'}</p>
                  <p><strong>Departamento:</strong> {selectedCustomer.departamento || 'No definido'}</p>
                  <p><strong>Visitas:</strong> {selectedCustomer.rentalsCount || 0} rentas</p>
                  <p><strong>Última visita:</strong> {selectedCustomer.lastVisit ? new Date(selectedCustomer.lastVisit).toLocaleDateString() : 'Nunca'}</p>
                </div>
              </div>
            ) : (
              <div className="text-center py-8 text-white/30 border border-white/5 border-dashed rounded-2xl">
                <Users className="w-8 h-8 mx-auto opacity-30 mb-1" />
                <p className="text-xs font-black uppercase tracking-wider">Ningún cliente seleccionado</p>
                <p className="text-[10px] text-white/40">Busca arriba o marca "Nuevo Cliente" para registrarlo.</p>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4 max-h-96 overflow-y-auto pr-1 pb-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-[10px] text-white/40 font-bold uppercase">Nombre Completo *</label>
                <Input
                  required
                  value={newRentalCustomerData.name}
                  onChange={e => setNewRentalCustomerData({...newRentalCustomerData, name: e.target.value})}
                  className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                  placeholder="Nombre y apellido..."
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] text-white/40 font-bold uppercase">Teléfono / WhatsApp *</label>
                <Input
                  required
                  value={newRentalCustomerData.phone}
                  onChange={e => setNewRentalCustomerData({...newRentalCustomerData, phone: e.target.value})}
                  className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                  placeholder="Número de contacto..."
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-[10px] text-white/40 font-bold uppercase">Cédula de Identidad (CI, opcional)</label>
                <Input
                  value={newRentalCustomerData.ci}
                  onChange={e => setNewRentalCustomerData({...newRentalCustomerData, ci: e.target.value})}
                  className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                  placeholder="Nº de carnet o pasaporte..."
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] text-white/40 font-bold uppercase">Correo Electrónico</label>
                <Input
                  value={newRentalCustomerData.email}
                  onChange={e => setNewRentalCustomerData({...newRentalCustomerData, email: e.target.value})}
                  className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                  placeholder="ejemplo@correo.com"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-[10px] text-white/40 font-bold uppercase">Nacionalidad</label>
                <Input
                  value={newRentalCustomerData.nacionalidad}
                  onChange={e => setNewRentalCustomerData({...newRentalCustomerData, nacionalidad: e.target.value})}
                  className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                  placeholder="Boliviana, etc."
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] text-white/40 font-bold uppercase">Departamento</label>
                <Input
                  value={newRentalCustomerData.departamento}
                  onChange={e => setNewRentalCustomerData({...newRentalCustomerData, departamento: e.target.value})}
                  className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                  placeholder="Cochabamba, etc."
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] text-white/40 font-bold uppercase">¿Cómo nos conoció?</label>
                <select
                  value={newRentalCustomerData.comoNosConociste}
                  onChange={e => setNewRentalCustomerData({...newRentalCustomerData, comoNosConociste: e.target.value})}
                  className="w-full bg-black/35 border border-white/10 rounded-xl px-2.5 h-10 text-xs font-bold text-white outline-none"
                >
                  <option value="" className="bg-brand-charcoal text-white">Seleccionar...</option>
                  <option value="Redes Sociales" className="bg-brand-charcoal text-white">Redes Sociales</option>
                  <option value="Recomendación" className="bg-brand-charcoal text-white">Recomendación</option>
                  <option value="Pasó por el local" className="bg-brand-charcoal text-white">Pasó por el local</option>
                  <option value="Otro" className="bg-brand-charcoal text-white">Otro</option>
                </select>
              </div>
            </div>

            <p className="rounded-xl border border-white/10 bg-black/20 p-3 text-[11px] leading-relaxed text-white/70">Las fotos de identificación se cargan desde «Completar cliente» mediante el almacenamiento privado por sucursal. No se crean enlaces públicos.</p>
          </div>
        )}

        {/* Documento de Identificación y Custodia */}
        <div className="bg-black/25 border border-white/10 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-xs font-black uppercase tracking-wider text-brand-yellow flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              Documento de Identificación / Garantía
            </label>
            <span className="text-[10px] text-white/40 font-bold uppercase">Control de Custodia</span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setNewRentalDocumentType('fisico')}
              className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                newRentalDocumentType === 'fisico'
                  ? 'bg-brand-yellow/15 border-brand-yellow text-brand-yellow'
                  : 'bg-black/30 border-white/5 text-white/60 hover:text-white hover:bg-white/5'
              }`}
            >
              <p className="text-[11px] font-black uppercase">🪪 Retenido Físico</p>
              <p className="text-[9px] text-white/50 mt-0.5">En caja/mostrador</p>
            </button>
            <button
              type="button"
              onClick={() => setNewRentalDocumentType('digital')}
              className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                newRentalDocumentType === 'digital'
                  ? 'bg-brand-yellow/15 border-brand-yellow text-brand-yellow'
                  : 'bg-black/30 border-white/5 text-white/60 hover:text-white hover:bg-white/5'
              }`}
            >
              <p className="text-[11px] font-black uppercase">📱 Digital Verificado</p>
              <p className="text-[9px] text-white/50 mt-0.5">En sistema seguro</p>
            </button>
            <button
              type="button"
              onClick={() => setNewRentalDocumentType('pendiente')}
              className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                newRentalDocumentType === 'pendiente'
                  ? 'bg-brand-yellow/15 border-brand-yellow text-brand-yellow'
                  : 'bg-black/30 border-white/5 text-white/60 hover:text-white hover:bg-white/5'
              }`}
            >
              <p className="text-[11px] font-black uppercase">⏳ Pendiente</p>
              <p className="text-[9px] text-white/50 mt-0.5">A presentar luego</p>
            </button>
          </div>

          {newRentalDocumentType === 'fisico' && (
            <div className="space-y-1.5 bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-3">
              <label className="text-[10px] text-emerald-400 font-bold uppercase">
                Ubicación / Detalle de Custodia Física
              </label>
              <Input
                placeholder="Ej. Cédula retenida en mostrador / Gaveta 1"
                value={newRentalDocumentCustody}
                onChange={e => setNewRentalDocumentCustody(e.target.value)}
                className="h-9 bg-black/40 border-white/10 text-white text-xs font-bold rounded-lg"
              />
              <p className="text-[10px] text-emerald-300/80">
                ✓ No se exige fotografía cuando el establecimiento custodia el documento físico.
              </p>
            </div>
          )}

          {newRentalDocumentType === 'digital' && (
            <div className="space-y-1 bg-white/5 border border-white/10 rounded-xl p-3 text-xs text-white/70">
              <p className="font-bold text-white">Documento Digital Almacenado de Manera Privada</p>
              <p className="text-[10px] text-white/50">
                {isModeExisting
                  ? 'Se utilizarán los documentos digitales verificados en el perfil privado del cliente.'
                  : 'Adjunte los archivos digitales en el formulario. El acceso está restringido a administradores.'}
              </p>
            </div>
          )}

          {newRentalDocumentType === 'pendiente' && (
            <div className="space-y-1.5 bg-amber-500/5 border border-amber-500/20 rounded-xl p-3">
              <label className="text-[10px] text-amber-400 font-bold uppercase">
                Observación de Entrega Pendiente
              </label>
              <Input
                placeholder="Ej. Cliente presentará documento antes de retirar"
                value={newRentalDocumentCustody}
                onChange={e => setNewRentalDocumentCustody(e.target.value)}
                className="h-9 bg-black/40 border-white/10 text-white text-xs font-bold rounded-lg"
              />
            </div>
          )}
        </div>

        <div className="flex gap-2 pt-4">
          <Button
            onClick={() => setNewRentalStep(2)}
            variant="ghost"
            className="flex-1 h-10 border border-white/10 hover:bg-white/5 text-white font-bold rounded-xl text-xs uppercase cursor-pointer"
          >
            Atrás
          </Button>
          <Button
            disabled={isModePending ? false : isModeExisting ? !selectedCustomer : (!newRentalCustomerData.name.trim() || !newRentalCustomerData.phone.trim() || !newRentalCustomerData.ci.trim())}
            onClick={() => setNewRentalStep(4)}
            className="flex-1 h-10 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black font-black rounded-xl text-xs uppercase cursor-pointer"
          >
            Siguiente
          </Button>
        </div>
      </div>
    );
  };

  const renderStep4 = () => {
    const isModeExisting = newRentalFlow !== 'immediate' && newRentalCustomerMode === 'existing';
    const selectedWalkInCustomer = newRentalFlow === 'immediate'
      ? customers.find(c => c.id === newRentalSelectedCustomerId)
      : undefined;
    const customerName = isModeExisting || selectedWalkInCustomer
      ? (selectedWalkInCustomer || customers.find(c => c.id === newRentalSelectedCustomerId))?.name
      : newRentalFlow === 'immediate' ? newRentalQuickName.trim() || 'Cliente pendiente' : newRentalCustomerMode === 'pending' ? 'Cliente pendiente' : newRentalCustomerData.name;
    const customerPhone = isModeExisting || selectedWalkInCustomer
      ? (selectedWalkInCustomer || customers.find(c => c.id === newRentalSelectedCustomerId))?.phone
      : newRentalFlow === 'immediate' ? newRentalQuickPhone.trim() || 'Pendiente de registrar' : newRentalCustomerMode === 'pending' ? 'Pendiente de registrar' : newRentalCustomerData.phone;
    const customerCI = isModeExisting || selectedWalkInCustomer
      ? (selectedWalkInCustomer || customers.find(c => c.id === newRentalSelectedCustomerId))?.ci
      : newRentalFlow === 'immediate' || newRentalCustomerMode === 'pending' ? 'Pendiente de registrar' : newRentalCustomerData.ci;

    const cartTotal = getCartTotal();

    return (
      <div className="space-y-4 font-sans text-white max-w-xl mx-auto py-4">
        <h3 className="text-base font-black uppercase tracking-wider text-brand-yellow-vibrant mb-4 text-center">
          Resumen de Confirmación
        </h3>

        {renderFreeTimeModeToggle()}

        {newRentalFlow === 'immediate' && !isFreeTime && (
          <div className="bg-emerald-500/5 border border-emerald-400/20 rounded-2xl p-4 space-y-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-emerald-200">Pago de este alquiler</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 text-[10px] font-bold uppercase text-white/50">
                Método de pago
                <select
                  aria-label="Método de pago del alquiler"
                  value={newRentalForm.paymentMethod}
                  onChange={e => setNewRentalForm(prev => ({ ...prev, paymentMethod: e.target.value }))}
                  className="block h-10 w-full rounded-xl border border-white/10 bg-black/35 px-3 text-xs font-bold text-white outline-none focus:border-brand-yellow"
                >
                  <option value="efectivo" className="bg-brand-charcoal">Efectivo</option>
                  <option value="qr" className="bg-brand-charcoal">QR</option>
                  <option value="transferencia" className="bg-brand-charcoal">Transferencia</option>
                </select>
              </label>
              <label className="space-y-1 text-[10px] font-bold uppercase text-white/50">
                Estado del pago
                <select
                  aria-label="Estado del pago del alquiler"
                  value={newRentalForm.paymentStatus}
                  onChange={e => setNewRentalForm(prev => ({ ...prev, paymentStatus: e.target.value as 'unpaid' | 'paid' }))}
                  className="block h-10 w-full rounded-xl border border-white/10 bg-black/35 px-3 text-xs font-bold text-white outline-none focus:border-brand-yellow"
                >
                  <option value="unpaid" className="bg-brand-charcoal">Pendiente de cobro</option>
                  <option value="paid" className="bg-brand-charcoal">Pago recibido</option>
                </select>
              </label>
            </div>
            <p className="text-[10px] text-white/45">
              {newRentalForm.paymentMethod === 'qr' || newRentalForm.paymentMethod === 'transferencia'
                ? 'Elegir QR o transferencia no confirma el pago. Marca “Pago recibido” solo después de verificar el abono.'
                : 'El cobro se registra en el historial solo si confirmas “Pago recibido”.'}
            </p>
          </div>
        )}
        {newRentalFlow === 'immediate' && isFreeTime && <p className="rounded-xl border border-emerald-400/20 bg-emerald-400/5 p-3 text-xs text-emerald-100">No se registra un cobro al entregar. El servidor calculará la liquidación en la devolución y allí eliges Efectivo, QR o Transferencia.</p>}

        {newRentalFlow === 'immediate' && <section className="space-y-3 rounded-2xl border border-amber-400/25 bg-amber-400/5 p-4" aria-label="Registro rápido del cliente">
          <div><h4 className="text-xs font-black uppercase text-amber-200">Registro rápido para entregar</h4><p className="mt-1 text-[11px] text-white/60">Ingresa un teléfono válido o vincula una ficha existente. La dirección, el CI y las fotos pueden completarse después.</p></div>
          <Button type="button" variant="outline" onClick={() => openCustomerPicker('wizard')} className="h-10 w-full border-white/20 bg-black/30 font-bold text-white hover:bg-white/10 hover:text-white">
            {newRentalSelectedCustomerId ? 'Cambiar cliente seleccionado' : 'Seleccionar cliente de la lista'}
          </Button>
          {newRentalSelectedCustomerId && (() => { const customer = customers.find(candidate => candidate.id === newRentalSelectedCustomerId); return customer ? <div className="rounded-lg border border-white/10 bg-black/20 p-3 text-xs text-white"><strong>{customer.name}</strong><span className="ml-2 text-white/70">{customer.phone}</span><span className="ml-2 text-amber-200">{getCustomerOrigin(customer) === 'web' ? 'Cliente web' : getCustomerOrigin(customer) === 'manual' ? 'Registrado en tienda' : 'Origen no determinado'}</span><button type="button" className="ml-2 underline" onClick={() => { setNewRentalSelectedCustomerId(null); setNewRentalQuickPhone(''); setNewRentalQuickName(''); }}>Quitar</button></div> : null; })()}
          {!newRentalSelectedCustomerId && <div className="grid gap-2 sm:grid-cols-2">
            <Input aria-label="Teléfono del cliente para entrega inmediata" inputMode="tel" autoComplete="tel" placeholder="Teléfono válido (obligatorio)" value={newRentalQuickPhone} onChange={event => setNewRentalQuickPhone(event.target.value)} className="border-white/10 bg-black/35 text-white" />
            <Input aria-label="Nombre del cliente para entrega inmediata" placeholder="Nombre (opcional)" value={newRentalQuickName} onChange={event => setNewRentalQuickName(event.target.value)} className="border-white/10 bg-black/35 text-white" />
          </div>}
          <label className="block text-[10px] font-bold uppercase text-white/60">Referencia de custodia (no escribas el número de documento)
            <Input aria-label="Referencia de custodia del documento" maxLength={240} placeholder="Ej. carnet físico en sobre de caja" value={newRentalDocumentCustody} onChange={event => setNewRentalDocumentCustody(event.target.value)} className="mt-1 border-white/10 bg-black/35 text-white" />
          </label>
        </section>}

        <div className="bg-black/25 border border-white/5 rounded-2xl p-4 space-y-3">
          <h4 className="text-xs font-black uppercase tracking-wider text-white/50 border-b border-white/5 pb-1">
            Datos del Cliente
          </h4>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <p><strong>Nombre:</strong> {customerName}</p>
            <p><strong>Teléfono:</strong> {customerPhone}</p>
            <p><strong>CI:</strong> {customerCI}</p>
            <p><strong>Tipo registro:</strong> {newRentalFlow === 'immediate' || newRentalCustomerMode === 'pending' ? 'Opcional al finalizar' : isModeExisting ? 'Existente' : 'Nuevo Registro'}</p>
          </div>
        </div>

        <div className="bg-black/25 border border-white/5 rounded-2xl p-4 space-y-3">
          <h4 className="text-xs font-black uppercase tracking-wider text-white/50 border-b border-white/5 pb-1">
            Detalles Operativos y Custodia
          </h4>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <p className="col-span-2">
              <strong>Modalidad:</strong>{' '}
              {newRentalFlow === 'immediate' ? (
                <span className="text-emerald-400 font-bold">⚡ Atención Inmediata en Mostrador (Entrega al registrar)</span>
              ) : (
                <span className="text-brand-yellow font-bold">📅 Reserva Administrativa Futura (Sin entrega inmediata)</span>
              )}
            </p>
            {isFreeTime ? <p className="col-span-2"><strong>Salida:</strong> se registrará con la hora del servidor al confirmar la entrega.</p> : <><p><strong>Fecha:</strong> {newRentalForm.date}</p><p><strong>Hora:</strong> {newRentalForm.pickupTime}</p></>}
            {isFreeTime
              ? <p className="col-span-2"><strong>Tarifa:</strong> Tiempo Libre · calcular según el tiempo utilizado</p>
              : <p><strong>Duración:</strong> {newRentalForm.duration}</p>}
            <p><strong>Método de pago:</strong> {isFreeTime ? 'Se elige al liquidar' : newRentalForm.paymentMethod === 'qr' ? 'QR' : newRentalForm.paymentMethod === 'transferencia' ? 'Transferencia' : 'Efectivo'}</p>
            <p><strong>Estado de pago:</strong> {isFreeTime ? 'Sin cobro al entregar' : newRentalForm.paymentStatus === 'paid' ? 'PAGO RECIBIDO' : 'PENDIENTE DE COBRO'}</p>
            <p><strong>Estado operativo:</strong> {newRentalForm.status === 'confirmed' ? 'CONFIRMADO' : 'PENDIENTE'}</p>
            <p className="col-span-2">
              <strong>Custodia de Documento:</strong>{' '}
              {newRentalDocumentType === 'fisico'
                ? `🪪 Retenido físicamente en local${newRentalDocumentCustody ? ` (${newRentalDocumentCustody})` : ''}`
                : newRentalDocumentType === 'digital'
                  ? '📱 Verificado digitalmente en sistema'
                  : `⏳ Pendiente de presentar${newRentalDocumentCustody ? ` (${newRentalDocumentCustody})` : ''}`}
            </p>
            {newRentalForm.notes && (
              <p className="col-span-2"><strong>Notas:</strong> {newRentalForm.notes}</p>
            )}
          </div>
        </div>

        <div className="bg-black/25 border border-white/5 rounded-2xl p-4 space-y-3">
          <h4 className="text-xs font-black uppercase tracking-wider text-white/50 border-b border-white/5 pb-1">
            Detalle de Artículos
          </h4>
          <div className="space-y-2">
            {newRentalCart.map((item, idx) => {
              const isCombo = item.product.components !== undefined;
              const price = isFreeTime ? null : calculatePrice(
                isCombo ? 'combo' : 'single', item.product.id, newRentalForm.duration, 1
              );
              return (
                <div key={idx} className="flex justify-between items-center text-xs">
                  <div>
                    <p className="font-bold">{item.product.name} x {item.quantity}</p>
                    {item.selectedWheelSize && (
                      <p className="text-[10px] text-white/40">Aro {item.selectedWheelSize}</p>
                    )}
                    {item.componentSelections && item.componentSelections.length > 0 && (
                      <p className="text-[9px] text-white/30">
                        {item.componentSelections.filter((cs: any) => cs.wheelSize).map((cs: any) => `Aro ${cs.wheelSize}`).join(', ')}
                      </p>
                    )}
                  </div>
              <span className="font-black text-brand-yellow">{isFreeTime ? 'Liquidar al retorno' : `Bs. ${(price || 0) * item.quantity}`}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="bg-brand-yellow text-brand-black p-5 rounded-2xl text-center shadow-lg shadow-brand-yellow/10">
          <p className="text-[10px] font-black uppercase tracking-wider mb-0.5">Monto Total a Cobrar</p>
          <p className="text-3xl font-black">{isFreeTime ? 'Liquidar al retorno' : `Bs. ${cartTotal}`}</p>
        </div>

        <div className="flex gap-2 pt-4">
          <Button
            onClick={() => setNewRentalStep(newRentalFlow === 'immediate' ? 1 : 3)}
            variant="ghost"
            className="flex-1 h-11 border border-white/10 hover:bg-white/5 text-white font-bold rounded-xl text-xs uppercase cursor-pointer"
          >
            Atrás
          </Button>
          {newRentalFlow === 'immediate' ? (
            <Button
              onClick={handleWizardSubmit}
              disabled={creatingManualRental}
              className="flex-1 h-11 bg-emerald-500 hover:bg-emerald-400 text-black font-black rounded-xl text-xs uppercase cursor-pointer shadow-lg shadow-emerald-500/20"
            >
              <Bike className="w-4 h-4 mr-1.5" />
              {creatingManualRental ? 'Registrando y entregando…' : 'Registrar y entregar'}
            </Button>
          ) : (
            <Button
              onClick={handleWizardSubmit}
              disabled={creatingManualRental}
              className="flex-1 h-11 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black font-black rounded-xl text-xs uppercase cursor-pointer shadow-lg shadow-brand-yellow/20"
            >
              <CheckCircle2 className="w-4 h-4 mr-1.5" />
              {creatingManualRental ? 'Creando reserva…' : 'Registrar reserva futura'}
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 pb-20">
      {/* Header with sound toggle */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight flex items-center gap-3">
            <div className="p-2 bg-brand-yellow/10 rounded-xl">
              <CalendarClock className="w-6 h-6 text-brand-yellow" />
            </div>
            Alquileres
          </h1>
          <p className="text-white/40 text-sm font-medium">Control operativo, entrega y devolución de alquileres</p>
        </div>
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSoundEnabled(!soundEnabled)}
            className={`rounded-xl text-xs font-black uppercase flex items-center gap-2 h-10 px-4 transition-all ${
              soundEnabled 
                ? 'bg-brand-yellow/10 text-brand-yellow border-brand-yellow/20 hover:bg-brand-yellow/20' 
                : 'bg-white/5 text-white/40 border-white/10 hover:bg-white/10'
            }`}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            {soundEnabled ? 'Sonido: Activado' : 'Sonido: Silenciado'}
          </Button>

          <Button
            onClick={() => {
              setNewRentalCart([]);
              setNewRentalStep(1);
              setNewRentalFlow('immediate');
              setIsFreeTime(false);
              setNewRentalDocumentType('pendiente');
              setUnitDocuments({});
              setUnitDocumentFiles({});
              setNewRentalDocumentCustody('');
              setNewRentalQuickPhone('');
              setNewRentalQuickName('');
              setNewRentalStore(adminProfile?.store && adminProfile.store !== 'all'
                ? adminProfile.store
                : inventory.find(item => item.itemType === 'bike' && item.active && item.availableForRental)?.store || 'Cochabamba');
              setNewRentalForm({
                date: toBoliviaDateString(),
                pickupTime: new Date().toTimeString().slice(0, 5),
                duration: '1 hora',
                deliveryService: false,
                pickupService: false,
                mapsLink: '',
                notes: '',
                paymentMethod: 'efectivo',
                paymentStatus: 'unpaid',
                status: 'confirmed'
              });
              setNewRentalCustomerMode('existing');
              setNewRentalSelectedCustomerId(null);
              setNewRentalCustomerData({
                name: '',
                phone: '',
                ci: '',
                email: '',
                nacionalidad: '',
                departamento: '',
                comoNosConociste: '',
                autofotoUrl: '',
                documentoUrl: '',
                documentoReversoUrl: ''
              });
              setNewRentalModalOpen(true);
            }}
            className="bg-brand-yellow text-brand-black hover:bg-brand-yellow/90 font-black text-xs uppercase rounded-xl h-10 px-4 flex items-center gap-2 shadow-lg shadow-brand-yellow/15"
          >
            <Plus className="w-4 h-4" strokeWidth={3} />
            <span>Nuevo Alquiler</span>
          </Button>

          <div className="relative flex-1 sm:flex-initial sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
            <Input 
              placeholder="Buscar por cliente, código..." 
              value={search} 
              onChange={e => setSearch(e.target.value)} 
              className="pl-9 bg-brand-charcoal border-white/10 h-10 rounded-xl text-sm font-bold text-white focus-visible:ring-brand-yellow" 
            />
          </div>
        </div>
      </div>

      {/* KPI Cards section */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Pendientes hoy', value: stats.pendingToday, color: 'text-yellow-400 bg-yellow-500/10 border-yellow-500/20' },
          { label: 'Activos hoy', value: stats.confirmedToday, color: 'text-green-400 bg-green-500/10 border-green-500/20' },
          { label: 'Pagados hoy', value: stats.paidToday, color: 'text-blue-400 bg-blue-500/10 border-blue-500/20' },
          { label: 'Expirados hoy', value: stats.expiredToday, color: 'text-zinc-400 bg-zinc-500/10 border-white/5' },
        ].map((s, i) => (
          <Card key={i} className="bg-brand-charcoal border-white/5 rounded-xl">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black uppercase text-white/40 tracking-wider mb-1">{s.label}</p>
                <p className="text-2xl font-black text-white">{s.value}</p>
              </div>
              <Badge className={`rounded-lg px-2.5 py-1.5 text-xs font-black uppercase ${s.color}`}>
                Hoy
              </Badge>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* ⚡ MODO MOSTRADOR: RESERVAS PENDIENTES */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-black text-white flex items-center gap-2 uppercase tracking-wide">
            <span className="flex h-3 w-3 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand-yellow opacity-75"></span>
              <span className="relative inline-flex rounded-full h-3 w-3 bg-brand-yellow"></span>
            </span>
            ⚡ Reservas Pendientes Entrantes (Agrupadas)
          </h2>
          <span className="text-white/40 text-xs font-bold uppercase">
            {currentPendingGroups.length} en cola
          </span>
        </div>

        {currentPendingGroups.length === 0 ? (
          <Card className="bg-brand-charcoal border-white/5 rounded-xl border-dashed">
            <CardContent className="p-10 text-center space-y-2">
              <div className="p-3 bg-green-500/15 text-green-400 rounded-full w-12 h-12 flex items-center justify-center mx-auto">
                <Check className="w-6 h-6" />
              </div>
              <p className="text-white font-black text-sm uppercase">¡Todo al día!</p>
              <p className="text-white/40 text-xs font-bold">No hay reservas pendientes de confirmar en este momento.</p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {currentPendingGroups.map(g => {
              const elapsedMin = getAgeMinutes(g.createdAt || g.createdDate);
              const isExpiredWarning = elapsedMin >= 30;

              return (
                <Card 
                  key={g.id} 
                  className={`bg-[#151515] border rounded-2xl transition-all shadow-md overflow-hidden ${
                    isExpiredWarning 
                      ? 'border-red-500/50 shadow-red-500/5 bg-red-950/[0.03]' 
                      : 'border-white/5 hover:border-white/10'
                  }`}
                >
                  <CardContent className="p-5 space-y-4 flex flex-col justify-between h-full">
                    <div className="flex justify-between items-start gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-black text-brand-yellow bg-brand-yellow/10 px-2 py-0.5 rounded-lg border border-brand-yellow/20">
                            {g.reservationCode || `ID: ${g.id.slice(-8)}`}
                          </span>
                          <Badge className={`${paymentStatusColors[g.paymentStatus || 'unpaid']} rounded-lg text-[9px] font-bold uppercase border-0`}>
                            {paymentStatusLabels[g.paymentStatus || 'unpaid']}
                          </Badge>
                        </div>
                        <h3 className="text-white font-black text-base">{g.customerName}</h3>
                      </div>
                      <ReservationAge createdAt={g.createdAt || g.createdDate} />
                    </div>

                    {isExpiredWarning && (
                      <div className="flex items-center gap-2 p-2 bg-red-500/10 border border-red-500/20 text-red-400 rounded-xl text-xs font-black uppercase">
                        <AlertTriangle className="w-4 h-4 animate-bounce shrink-0" />
                        <span>¡Alerta! Lleva más de 30 mins sin confirmación</span>
                      </div>
                    )}

                    {/* Group Items list */}
                    <div className="space-y-2 text-xs bg-black/30 p-3 rounded-xl border border-white/[0.02]">
                      <p className="text-white/30 font-bold uppercase text-[9px]">Productos contratados</p>
                      <div className="space-y-1 font-sans">
                        {g.items.map((item, idx) => (
                          <div key={idx} className="flex justify-between text-white font-black">
                            <span>{item.quantity}x {item.productName}</span>
                            {item.selectedWheelSize && <span className="text-[10px] text-brand-yellow">Aro {item.selectedWheelSize}</span>}
                          </div>
                        ))}
                      </div>
                      <div className="grid grid-cols-2 gap-2 mt-2 pt-2 border-t border-white/5 text-[11px] text-white/50">
                        <p>📅 {g.items[0]?.date}</p>
                        <p>🕒 {g.items[0]?.pickupTime}</p>
                        <p>⏳ {g.items[0]?.duration}</p>
                        <p className="col-span-2 uppercase">💳 {paymentMethodsFor(g).label}</p>
                      </div>
                    </div>

                    <div className="flex justify-between items-center gap-4">
                      <div>
                        <p className="text-[9px] text-white/30 font-bold uppercase">Monto Total</p>
                        <p className="text-2xl font-black text-brand-yellow">Bs. {g.total}</p>
                      </div>
                      {g.notes && (
                        <div className="text-right max-w-[60%]">
                          <p className="text-[9px] text-white/30 font-bold uppercase">Notas</p>
                          <p className="text-white/60 text-[11px] font-medium italic truncate">{g.notes}</p>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/5">
                      <Button
                        size="sm"
                        disabled={Boolean(busyActionByGroup[g.id])}
                        onClick={() => handleConfirmGroup(g)}
                        className="bg-green-600 hover:bg-green-700 text-white rounded-full h-11 text-xs font-black uppercase flex items-center justify-center gap-1.5"
                      >
                        <CheckCircle2 className="w-4 h-4" /> {busyActionByGroup[g.id] === 'confirm' ? 'Confirmando…' : 'Confirmar'}
                      </Button>

                      <Button
                        size="sm"
                        disabled={Boolean(busyActionByGroup[g.id])}
                        onClick={() => openPaymentDialog(g)}
                        className="bg-blue-600 hover:bg-blue-700 text-white rounded-full h-11 text-[11px] font-black uppercase flex items-center justify-center gap-1"
                      >
                        <Wallet className="w-3.5 h-3.5" /> Caja
                      </Button>

                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => window.open(generateAdminReplyWhatsAppLink(g.customerPhone, g.reservationCode || '', g.customerName, g.status, publicBusinessConfig.businessName), '_blank')}
                        className="border-green-500/20 text-green-400 hover:bg-green-500/10 rounded-full h-11 text-xs font-black uppercase flex items-center justify-center gap-1"
                      >
                        <Phone className="w-4 h-4" /> WhatsApp
                      </Button>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        size="sm"
                        disabled={Boolean(busyActionByGroup[g.id])}
                        onClick={() => handleCancelGroup(g)}
                        className="bg-red-500/10 hover:bg-red-500 hover:text-white text-red-400 rounded-full h-9 text-[10px] font-black uppercase flex items-center justify-center gap-1"
                      >
                        <Ban className="w-3.5 h-3.5" /> {busyActionByGroup[g.id] === 'cancel' ? 'Cancelando…' : 'Cancelar'}
                      </Button>

                      <Button
                        size="sm"
                        disabled={Boolean(busyActionByGroup[g.id])}
                        onClick={() => handleExpireGroup(g)}
                        className="bg-[#2D2D2D] hover:bg-zinc-700 text-zinc-400 hover:text-white rounded-full h-9 text-[10px] font-black uppercase flex items-center justify-center gap-1"
                      >
                        <Clock className="w-3.5 h-3.5" /> {busyActionByGroup[g.id] === 'expire' ? 'Expirando…' : 'Expirar'}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* GENERAL LOG LIST & SEARCH */}
      <div className="space-y-4">
        <div className="flex items-center justify-between border-t border-white/10 pt-6">
          <h2 className="text-lg font-black text-white uppercase tracking-wide">
            📋 Registro General de Alquileres (Agrupados)
          </h2>
        </div>

        {/* Filters */}
        <div className="flex gap-2 flex-wrap">
          {[
            { l: 'Todos', v: 'all' },
            { l: 'Pendientes', v: 'pending' },
            { l: 'Confirmados', v: 'confirmed' },
            { l: 'Entregados (En Uso)', v: 'delivered' },
            { l: 'Devueltos', v: 'returned' },
            { l: 'Cancelados', v: 'cancelled' },
            { l: 'Expirados', v: 'expired' }
          ].map(f => (
            <Button
              key={f.v}
              variant={filter === f.v ? 'default' : 'outline'}
              size="sm"
              className={`rounded-xl text-xs font-black ${
                filter === f.v 
                  ? 'bg-brand-yellow text-brand-black hover:bg-brand-yellow/90' 
                  : 'bg-[#151515] text-white/50 border-white/10 hover:bg-white/5 hover:text-white'
              }`}
              onClick={() => setFilter(f.v)}
            >
              {f.l}
            </Button>
          ))}
        </div>

        {/* General rentals table log */}
        <div className="space-y-2">
          {filteredGrouped.length === 0 ? (
            <div className="text-center py-16">
              <CalendarClock className="w-12 h-12 text-white/10 mx-auto mb-3" />
              <p className="text-white/20 font-bold text-sm uppercase">Sin alquileres encontrados</p>
            </div>
          ) : (
            filteredGrouped.map(g => (
              <div 
                key={g.id} 
                className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-4 bg-[#141414] rounded-2xl border border-white/5 hover:border-white/10 hover:bg-white/[0.01] transition-all"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[10px] font-black text-brand-yellow bg-brand-yellow/5 px-2 py-0.5 rounded border border-brand-yellow/10">
                      {g.reservationCode || `ID: ${g.id.slice(-8)}`}
                    </span>
                    <p className={`font-black text-sm ${g.customerPending ? 'text-amber-200' : 'text-white'}`}>{g.customerPending ? 'Cliente pendiente' : g.customerName}</p>
                    <Badge className={`${statusColors[g.status] || 'bg-white/10 text-white'} rounded-full px-2 py-0.5 text-[9px] font-black uppercase border`}>
                      {statusLabels[g.status] || g.status}
                    </Badge>
                    {g.freeTimeMode && <Badge className="rounded-full border-0 bg-amber-400/15 px-2 py-0.5 text-[9px] font-black uppercase text-amber-200">Tiempo Libre</Badge>}
                    <Badge className={`${paymentStatusColors[g.paymentStatus || 'unpaid']} rounded-full px-1.5 py-0.2 text-[8px] font-bold uppercase`}>
                      {paymentStatusLabels[g.paymentStatus || 'unpaid']}
                    </Badge>
                    {isPastDue(g) && (
                      <Badge className="bg-red-500/20 text-red-400 border-red-500/30 rounded-full px-2 py-0.5 text-[9px] font-black uppercase border animate-pulse">
                        ⚠️ Devolución Vencida
                      </Badge>
                    )}
                    {g.damagedOnReturn && (
                      <Badge className="bg-amber-500/20 text-amber-400 border-amber-500/30 rounded-full px-2 py-0.5 text-[9px] font-black uppercase border">
                        🔧 Con daño reportado
                      </Badge>
                    )}
                  </div>
                  <div className="text-white/50 text-xs font-bold mt-1 font-sans flex flex-wrap gap-1.5">
                    {g.items.map((item, idx) => (
                      <span key={idx} className="bg-white/[0.03] border border-white/5 px-2 py-0.5 rounded text-[11px]">
                        {item.quantity}x {item.productName} {item.selectedWheelSize ? `(Aro ${item.selectedWheelSize})` : ''}
                      </span>
                    ))}
                  </div>
                  <p className="text-white/50 text-[10px] font-bold mt-1.5 uppercase">
                    {g.freeTimeMode && g.status === 'delivered' ? <>En curso · {g.items.filter(item => item.freeTimeState === 'active').map((item, index) => <span key={item.id}> #{index + 1} <FreeTimeClock clockOffsetMs={clockOffsetMs} startedAtMs={item.startTimestamp} /></span>)} · teléfono {g.customerPhone || 'pendiente'} · Cobros: {paymentMethodsFor(g).label}</> : <>Agendado: {g.items[0]?.date} a las {g.items[0]?.pickupTime} • Duración: {g.items[0]?.duration} • Cobros: {paymentMethodsFor(g).label}</>}
                  </p>
                </div>

                <div className="flex sm:flex-col items-end justify-between sm:justify-start w-full sm:w-auto border-t sm:border-t-0 pt-2 sm:pt-0 border-white/5 shrink-0">
                  <p className="text-brand-yellow font-black text-base">Bs. {g.total}</p>
                  <p className="text-[9px] text-white/20 font-bold">
                    Creado: {formatDateTime(g.createdAt)}
                  </p>
                </div>

                {/* Actions bar */}
                <div className="flex gap-1.5 shrink-0 w-full sm:w-auto justify-end items-center">
                  {g.customerPending && (
                    <Button size="sm" onClick={() => { setPendingCustomerLinkCode(g.reservationCode); setLinkCustomerMode('existing'); setLinkCustomerId(''); setLinkCustomerError(''); }} className="h-9 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 text-[10px] font-black uppercase text-amber-200 hover:bg-amber-400/20">
                      Completar cliente
                    </Button>
                  )}
                  {(g.status === 'confirmed' || g.status === 'Confirmado') && (
                    <Button
                      size="sm"
                      disabled={Boolean(busyActionByGroup[g.id])}
                      onClick={() => handleDeliverGroup(g)}
                      className="h-9 px-3 rounded-xl bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600 hover:text-white text-[10px] font-black uppercase border border-emerald-500/30"
                      title="Marcar bicicleta como entregada físicamente al cliente"
                    >
                      <Bike className="w-3.5 h-3.5 mr-1" /> Entregar
                    </Button>
                  )}
                  {(g.status === 'delivered' || g.status === 'Entregado') && (
                    <Button
                      size="sm"
                      onClick={() => openReturnDialog(g)}
                      className="h-9 px-3 rounded-xl bg-blue-600/20 text-blue-300 hover:bg-blue-600 hover:text-white text-[10px] font-black uppercase border border-blue-500/30"
                      title="Registrar devolución y liberar stock"
                    >
                      <RotateCcw className="w-3.5 h-3.5 mr-1" /> Devolver
                    </Button>
                  )}
                  <Button 
                    variant="ghost" 
                    size="icon" 
                    className="w-9 h-9 rounded-xl bg-white/5 text-white/40 hover:bg-brand-yellow hover:text-brand-black" 
                    aria-label={`Ver detalles de ${g.reservationCode || g.id}`}
                    onClick={() => setSelected(g)}
                  >
                    <Info className="w-4 h-4" />
                  </Button>
                  {(g.status === 'pending' || g.status === 'Pendiente' || g.status === 'confirmed' || g.status === 'Confirmado') && (
                    <Button
                      variant="ghost" size="icon"
                      className="w-9 h-9 rounded-xl bg-white/5 text-red-400/60 hover:bg-red-500 hover:text-white"
                      disabled={Boolean(busyActionByGroup[g.id])}
                      onClick={() => handleDeleteGroup(g)} title="Cancelar y conservar historial"
                    >
                      <Ban className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* RETURN MODAL (WITH OPTIONAL DAMAGE / MAINTENANCE / LATE FEE / SETTLEMENT) */}
      <Dialog open={!!returnModalGroup} onOpenChange={v => { if (!v && (!returnModalGroup || !busyActionByGroup[returnModalGroup.id])) setReturnModalGroup(null); }}>
        <DialogContent className="max-w-lg bg-brand-charcoal border border-white/10 text-white rounded-3xl p-6 font-sans">
          {returnModalGroup && (() => {
            const groupMovements = rentalPaymentMovements.filter(m => m.reservationCode === returnModalGroup.reservationCode);
            const receipts = groupMovements.filter(m => m.type === 'receipt');
            const refunds = groupMovements.filter(m => m.type === 'refund');
            const legacyRows = groupMovements.length === 0 ? returnModalGroup.items.filter(item => item.paymentStatus === 'paid') : [];
            const totalPaid = receipts.reduce((sum, m) => sum + (Number(m.amount) || 0), 0) + legacyRows.reduce((sum, item) => sum + (Number(item.amountPaid) || Number(item.total) || 0), 0) - refunds.reduce((sum, m) => sum + (Number(m.amount) || 0), 0);
            const pendingBalance = Math.max(0, returnModalGroup.total - totalPaid);
            const totalAdjustments = (Number(returnExtraHoursFee) || 0) + (Number(returnDamageFee) || 0);
            const finalTotalToSettle = pendingBalance + totalAdjustments;

            return (
              <div className="space-y-4">
                <DialogHeader>
                  <DialogTitle className="text-lg font-black flex items-center gap-2 text-white">
                    <RotateCcw className="w-5 h-5 text-brand-yellow" />
                    Cierre y Devolución ({returnModalGroup.reservationCode || returnModalGroup.id.slice(-6)})
                  </DialogTitle>
                </DialogHeader>

                <div className="bg-black/30 p-3.5 rounded-2xl border border-white/5 text-xs space-y-1.5">
                  <p className="text-white/50 font-bold uppercase text-[9px]">Cliente: {returnModalGroup.customerName}</p>
                  {returnModalGroup.freeTimeMode && <p className="font-bold text-amber-200">Tiempo Libre · el servidor calculará duración y tarifa al confirmar la devolución.</p>}
                  {returnModalGroup.items.map((item, idx) => {
                    const canReturn = ['delivered', 'Entregado'].includes(item.status);
                    const label = (idx + 1) + '. ' + item.quantity + ' × ' + item.productName
                      + (item.selectedWheelSize ? ' · Aro ' + item.selectedWheelSize : '');
                    return <label key={item.id} className="flex items-start gap-2 text-white">
                      {<input type={returnModalGroup.freeTimeMode ? 'radio' : 'checkbox'} name={returnModalGroup.freeTimeMode ? 'free-time-return-row' : undefined} disabled={!canReturn || Boolean(busyActionByGroup[returnModalGroup.id])} checked={canReturn && returnSelectedIds.includes(item.id)}
                        onChange={event => {
                          setReturnRegisterPayment(false);
                          setReturnPhysicalDocReturned(false);
                          setReturnSelectedIds(ids => returnModalGroup.freeTimeMode ? [item.id] : event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id));
                        }} />}
                      <span>{label} · {canReturn ? 'Entregada' : item.status}{item.freeTimeMode && canReturn && <> · <FreeTimeClock clockOffsetMs={clockOffsetMs} startedAtMs={item.startTimestamp} /></>}</span>
                    </label>;
                  })}
                  {!returnModalGroup.freeTimeMode && returnSelectedIds.length < returnModalGroup.items.length &&
                    <p className="text-amber-200">Registra los pagos y la devolución de documentos por separado.</p>}
                </div>

                {/* Financial Summary */}
                {!returnModalGroup.freeTimeMode && <div className="bg-black/30 p-3.5 rounded-2xl border border-white/5 space-y-2 text-xs">
                  <div className="flex justify-between items-center text-white/60">
                    <span>Importe original acordado:</span>
                    <span className="font-mono font-bold text-white">Bs. {returnModalGroup.total}</span>
                  </div>
                  <div className="flex justify-between items-center text-white/60">
                    <span>Pagos ya registrados:</span>
                    <span className="font-mono font-bold text-emerald-400">Bs. {totalPaid}</span>
                  </div>
                  <div className="flex justify-between items-center text-white/80 border-t border-white/10 pt-1.5 font-bold">
                    <span>Saldo pendiente base:</span>
                    <span className="font-mono text-brand-yellow">Bs. {pendingBalance}</span>
                  </div>
                </div>}

                {/* Adjustments: Return time and extra fees */}
                {!returnModalGroup.freeTimeMode && <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] text-white/40 font-bold uppercase">Hora real retorno</label>
                    <Input
                      type="time"
                      value={returnActualTime}
                      onChange={e => setReturnActualTime(e.target.value)}
                      className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-white/40 font-bold uppercase">Recargo tiempo extra (Bs)</label>
                    <Input
                      type="number" min={0} step={1}
                      value={returnExtraHoursFee}
                      onChange={e => {
                        const val = Math.max(0, Number(e.target.value) || 0);
                        setReturnExtraHoursFee(val);
                        setReturnPaymentAmount(String(pendingBalance + val + returnDamageFee));
                      }}
                      className="bg-black/35 border-white/10 h-10 text-xs font-bold text-white rounded-xl"
                    />
                  </div>
                </div>}

                {/* Damaged bikes & damage fee */}
                <div className={`grid ${returnModalGroup.freeTimeMode ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
                  {returnModalGroup.freeTimeMode ? <label className="flex items-center gap-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-xs font-bold text-amber-200">
                    <input type="checkbox" checked={returnDamagedUnits > 0} onChange={event => setReturnDamagedUnits(event.target.checked ? 1 : 0)} />
                    Bicicleta dañada: apartar en mantenimiento
                  </label> : <div className="space-y-1">
                    <label className="text-[10px] text-amber-300 font-bold uppercase">Bicicletas a taller</label>
                    <Input type="number" min={0} step={1} value={returnDamagedUnits} onChange={e => setReturnDamagedUnits(Math.max(0, Math.floor(Number(e.target.value) || 0)))} className="bg-black/35 border-amber-500/20 h-10 text-xs font-bold text-amber-200 rounded-xl" />
                  </div>}
                  {!returnModalGroup.freeTimeMode && <div className="space-y-1">
                    <label className="text-[10px] text-amber-300 font-bold uppercase">Recargo por daños (Bs)</label>
                    <Input
                      type="number" min={0} step={1}
                      value={returnDamageFee}
                      onChange={e => {
                        const val = Math.max(0, Number(e.target.value) || 0);
                        setReturnDamageFee(val);
                        setReturnPaymentAmount(String(pendingBalance + returnExtraHoursFee + val));
                      }}
                      className="bg-black/35 border-amber-500/20 h-10 text-xs font-bold text-amber-200 rounded-xl"
                    />
                  </div>}
                </div>

                {/* Settlement payment */}
                {returnModalGroup.freeTimeMode ? <p className="rounded-xl border border-amber-400/20 bg-amber-400/5 p-3 text-xs text-amber-100">Después de registrar la devolución se mostrará la liquidación del servidor y podrás cobrar el total o un abono en Efectivo, QR o Transferencia.</p> : <div className="rounded-2xl bg-black/40 border border-white/10 p-3.5 space-y-2">
                  <div className="flex items-center justify-between font-black text-sm text-brand-yellow">
                    <span>Total a liquidar:</span>
                    <span className="text-lg">Bs. {finalTotalToSettle}</span>
                  </div>

                  <div className="flex items-center gap-2 pt-1 border-t border-white/10">
                    <input
                      type="checkbox"
                      id="registerPaymentReturn"
                      checked={returnRegisterPayment}
                      onChange={e => setReturnRegisterPayment(e.target.checked)}
                      className="rounded border-white/10 bg-black/40 text-brand-yellow focus:ring-0 cursor-pointer"
                    />
                    <label htmlFor="registerPaymentReturn" className="text-xs font-bold text-white cursor-pointer select-none">
                      Registrar cobro de liquidación en este momento
                    </label>
                  </div>

                  {returnRegisterPayment && returnSelectedIds.length === returnModalGroup.items.length && (
                    <div className="grid grid-cols-2 gap-2 pt-2">
                      <select
                        value={returnPaymentMethod}
                        onChange={e => setReturnPaymentMethod(e.target.value as any)}
                        className="bg-black/40 border border-white/10 rounded-xl px-2 h-9 text-xs font-bold text-white"
                      >
                        <option value="Efectivo" className="bg-brand-charcoal text-white">Efectivo</option>
                        <option value="QR" className="bg-brand-charcoal text-white">QR</option>
                        <option value="Transferencia" className="bg-brand-charcoal text-white">Transferencia</option>
                      </select>
                      <Input
                        type="number"
                        value={returnPaymentAmount}
                        onChange={e => setReturnPaymentAmount(e.target.value)}
                        placeholder="Monto a cobrar..."
                        className="bg-black/40 border-white/10 h-9 text-xs font-black text-brand-yellow rounded-xl"
                      />
                    </div>
                  )}
                </div>}

                {/* Physical ID document return */}
                {returnSelectedIds.length > 1 && returnModalGroup.items.some(item => returnSelectedIds.includes(item.id) && item.documentCustodyType === 'physical') && <p className="text-xs text-amber-200">Registra la devolución de cada documento físico por separado desde el detalle del alquiler.</p>}
                {returnSelectedIds.length === 1 && returnModalGroup.items.some(item => returnSelectedIds.includes(item.id) && (item.documentCustodyType === 'physical' || !item.documentCustodyType)) && <div className="flex items-center gap-2 p-3 bg-white/5 rounded-xl border border-white/5">
                  <input
                    type="checkbox"
                    id="docReturned"
                    checked={returnPhysicalDocReturned}
                    onChange={e => setReturnPhysicalDocReturned(e.target.checked)}
                    className="rounded border-white/10 bg-black/40 text-brand-yellow focus:ring-0 cursor-pointer"
                  />
                  <label htmlFor="docReturned" className="text-xs font-bold text-white/80 cursor-pointer select-none">
                    🪪 Confirmo devolución del documento físico al cliente
                  </label>
                </div>}

                <div className="space-y-1">
                  <label className="text-[10px] text-white/40 font-bold uppercase">Observaciones de recepción / Estado físico</label>
                  <textarea
                    placeholder="Ej. Todo entregado en buen estado / Freno trasero requiere ajuste..."
                    value={returnNotes}
                    onChange={e => setReturnNotes(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-xl p-3 h-16 text-xs font-bold text-white outline-none focus:border-brand-yellow resize-none"
                  />
                </div>

                <div className="flex gap-2 pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={Boolean(busyActionByGroup[returnModalGroup.id])}
                    onClick={() => setReturnModalGroup(null)}
                    className="flex-1 h-11 rounded-xl border border-white/10 text-white/60 hover:text-white font-bold text-xs uppercase cursor-pointer"
                  >
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    disabled={Boolean(busyActionByGroup[returnModalGroup.id])}
                    onClick={handleConfirmReturnGroup}
                    className="flex-1 h-11 rounded-xl bg-brand-yellow hover:bg-brand-yellow-light text-brand-black font-black text-xs uppercase cursor-pointer"
                  >
                    {busyActionByGroup[returnModalGroup.id] === 'return' ? 'Registrando cierre…' : 'Confirmar Devolución y Cerrar'}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Auditable receipt, refund and correction entry. */}
      <Dialog open={!!paymentModalGroup} onOpenChange={open => { if (!open && (!paymentModalGroup || !busyActionByGroup[paymentModalGroup.id])) setPaymentModalGroup(null); }}>
        <DialogContent className="max-w-md w-[95vw] bg-brand-charcoal border border-white/10 text-white rounded-3xl p-6">
          {paymentModalGroup && (() => {
            const group = paymentModalGroup;
            const groupMovements = rentalPaymentMovements.filter(m => m.reservationCode === group.reservationCode);
            const receipts = groupMovements.filter(m => m.type === 'receipt');
            const refunds = groupMovements.filter(m => m.type === 'refund');
            const corrections = groupMovements.filter(m => m.type === 'correction');
            const legacyRows = groupMovements.length === 0 ? group.items.filter(item => item.paymentStatus === 'paid') : [];
            const grossReceipts = receipts.reduce((sum, m) => sum + (Number(m.amount) || 0), 0) + legacyRows.reduce((sum, item) => sum + (Number(item.amountPaid) || Number(item.total) || 0), 0);
            const refundedTotal = refunds.reduce((sum, m) => sum + (Number(m.amount) || 0), 0);
            const correctedTotal = corrections.reduce((sum, m) => sum + (Number(m.amount) || 0), 0);
            const methodSummary = paymentMethodsFor(group).summary;
            const references = [
              ...receipts.map(m => ({ id: String(m.movementId || m.id), label: `Cobro ${String(m.movementId || m.id).slice(-8)} · Bs. ${m.amount}` })),
              ...legacyRows.map(item => ({ id: `legacy_${item.id.replace(/[^A-Za-z0-9_-]/g, '_')}`, label: `Registro histórico · Bs. ${Number(item.amountPaid) || Number(item.total) || 0}` })),
            ];
            return <div className="space-y-4">
              <DialogHeader><DialogTitle className="text-white font-black">Movimiento de caja · {group.reservationCode}</DialogTitle></DialogHeader>
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-black/30 p-3 text-xs">
                <p>Contratado <strong>Bs. {group.total.toFixed(2)}</strong></p><p>Cobrado <strong>Bs. {grossReceipts.toFixed(2)}</strong></p>
                <p>Reembolsado <strong>Bs. {refundedTotal.toFixed(2)}</strong></p><p>Corregido <strong>Bs. {correctedTotal.toFixed(2)}</strong></p>
                <p>Efectivo neto <strong>Bs. {(grossReceipts - refundedTotal).toFixed(2)}</strong></p>
                <p>Ingreso neto reconocido <strong>Bs. {(grossReceipts - refundedTotal - correctedTotal).toFixed(2)}</strong></p>
                <p>Pendiente <strong>Bs. {Math.max(0, group.total - grossReceipts).toFixed(2)}</strong></p>
                <p className="col-span-2 break-words">Métodos de cobro: <strong>{paymentMethodsFor(group).label}</strong></p>
                {methodSummary.legacyUnspecified && <p className="col-span-2 text-amber-200">El registro histórico no identifica el método de pago.</p>}
              </div>
              <label className="block text-xs font-bold">Tipo<select className="mt-1 w-full rounded-lg bg-black/40 border border-white/10 p-2" value={paymentType} onChange={e => setPaymentType(e.target.value as typeof paymentType)}><option value="receipt">Registrar cobro</option><option value="refund">Registrar reembolso</option><option value="correction">Corregir cobro (sin salida de caja)</option></select></label>
              <label className="block text-xs font-bold">Importe (Bs.)<Input type="number" min="0.01" step="0.01" value={paymentAmount} onChange={e => setPaymentAmount(e.target.value)} className="mt-1 bg-black/40" /></label>
              <label className="block text-xs font-bold">Método<select className="mt-1 w-full rounded-lg bg-black/40 border border-white/10 p-2" value={paymentMethod} onChange={e => setPaymentMethod(e.target.value as typeof paymentMethod)}><option>Efectivo</option><option>QR</option><option>Transferencia</option></select></label>
              {paymentType !== 'receipt' && <>
                <label className="block text-xs font-bold">Cobro de referencia<select className="mt-1 w-full rounded-lg bg-black/40 border border-white/10 p-2" value={paymentReference} onChange={e => setPaymentReference(e.target.value)}><option value="">Seleccionar cobro</option>{references.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
                <label className="block text-xs font-bold">Motivo<textarea value={paymentReason} onChange={e => setPaymentReason(e.target.value)} className="mt-1 w-full rounded-lg bg-black/40 border border-white/10 p-2" /></label>
              </>}
              {((paymentType === 'receipt' && paymentMethod !== 'Efectivo') || paymentType !== 'receipt') && <label className="flex gap-2 items-start text-xs"><input type="checkbox" checked={paymentConfirmed} onChange={e => setPaymentConfirmed(e.target.checked)} />{paymentType === 'receipt' ? 'Confirmo que el pago QR/transferencia fue recibido.' : `Confirmo expresamente este ${paymentType === 'refund' ? 'reembolso' : 'ajuste contable'}.`}</label>}
              <div className="flex gap-2"><Button variant="ghost" disabled={Boolean(busyActionByGroup[group.id])} onClick={() => setPaymentModalGroup(null)}>Cancelar</Button><Button disabled={Boolean(busyActionByGroup[group.id]) || Number(paymentAmount) <= 0 || ((paymentType !== 'receipt') && (!paymentReference || !paymentReason.trim() || !paymentConfirmed)) || ((paymentType === 'receipt' && paymentMethod !== 'Efectivo') && !paymentConfirmed)} onClick={handleRecordPaymentMovement}>{busyActionByGroup[group.id] === 'payment' ? 'Registrando…' : 'Guardar movimiento'}</Button></div>
            </div>;
          })()}
        </DialogContent>
      </Dialog>

      <Dialog open={!!freeTimeReceiptGroup} onOpenChange={open => { if (!open) setFreeTimeReceiptGroup(null); }}>
        <DialogContent className="max-w-md w-[95vw] max-h-[90vh] overflow-y-auto bg-brand-charcoal border border-white/10 text-white rounded-3xl p-6">
          {freeTimeReceiptGroup && (() => {
            const group = freeTimeReceiptGroup;
            const methodSummary = paymentMethodsFor(group).summary;
            const paid = methodSummary.hasLedger ? methodSummary.netReceipts : group.items.reduce((sum, row) => sum + (Number(row.amountPaid) || 0), 0);
            const hasOpenUnits = group.items.some(row => row.freeTimeState === 'active');
            const hasExcess = group.items.some(row => row.freeTimePricing?.status === 'excess_review');
            const hasMissingRate = group.items.some(row => row.freeTimeState === 'closed' && row.freeTimePricing?.status === 'rate_unavailable');
            return <div className="space-y-4">
              <DialogHeader><DialogTitle className="font-black text-white">Comprobante · Tiempo Libre</DialogTitle></DialogHeader>
              <div className="rounded-xl border border-white/10 bg-black/30 p-4 text-sm">
                <p className="font-black text-brand-yellow">{group.reservationCode}</p>
                <p className="text-white/60">Cliente: {group.customerName}{group.customerPhone ? ` · ${group.customerPhone}` : ''}</p>
                {group.items.map(row => <section key={row.id} className="mt-2 border-t border-white/10 pt-2">
                  <p>{row.productNameSnapshot || row.productName}{row.selectedWheelSize ? ' · Aro ' + row.selectedWheelSize : ''}</p>
                  <p className="text-white/60">Salida: {row.freeTimeStartedAt ? formatDateTime(row.freeTimeStartedAt) : 'Registrada por servidor'}</p>
                  {row.freeTimeState === 'active' ? <p>En curso</p> : <>
                    <p className="text-white/60">Devolución: {row.returnedAt ? formatDateTime(row.returnedAt) : 'Hora autorizada por el servidor'}</p>
                    <p className="text-white/60">Duración exacta: <span className="font-mono tabular-nums text-white">{formatElapsedHms(row.freeTimeElapsedMilliseconds)}</span></p>
                    {group.items.length > 1 && <p>Liquidado: Bs. {(row.total || 0).toFixed(2)}</p>}
                  </>}
                </section>)}

              </div>
              <div className="space-y-1 rounded-xl border border-white/10 bg-black/30 p-4 text-sm">
                <p className="flex justify-between"><span>Total liquidado</span><strong>Bs. {group.total.toFixed(2)}</strong></p>
                <p className="flex justify-between"><span>Pagos registrados</span><strong>Bs. {paid.toFixed(2)}</strong></p>
                <p className="flex justify-between"><span>Saldo conocido</span><strong>Bs. {Math.max(0, group.total - paid).toFixed(2)}</strong></p>
                <p className="break-words text-xs text-white/65">Métodos: {paymentMethodsFor(group).label}</p>
                {hasOpenUnits && <p role="status" className="text-xs text-amber-200">Quedan bicicletas en curso. El importe liquidado es parcial.</p>}
                {hasExcess && <p role="status" className="mt-2 rounded-lg bg-amber-500/10 p-2 text-xs font-bold text-amber-200">Tiempo superior a 8 horas: el exceso queda pendiente de revisión; el importe conocido no cierra el saldo total.</p>}
                {hasMissingRate && <p role="status" className="mt-2 rounded-lg bg-amber-500/10 p-2 text-xs font-bold text-amber-200">No hay una tarifa capturada para liquidar esta sesión.</p>}
              </div>
              <Button className="w-full bg-brand-yellow font-black text-brand-black" onClick={() => setFreeTimeReceiptGroup(null)}>Cerrar comprobante</Button>
            </div>;
          })()}
        </DialogContent>
      </Dialog>

      {/* RESERVATION DETAIL MODAL */}
      <Dialog open={!!selected} onOpenChange={v => { if (!v && (!selected || !busyActionByGroup[selected.id])) setSelected(null); }}>
        <DialogContent className="max-w-4xl w-[95vw] max-h-[90vh] overflow-y-auto bg-brand-charcoal border border-white/10 text-white p-0 rounded-3xl">
          {selected && (
            <>
              <DialogHeader className="p-6 border-b border-white/5 flex flex-row items-center justify-between">
                <div>
                  <DialogTitle className="text-lg font-black flex items-center gap-2">
                    Detalle de Reserva
                  </DialogTitle>
                  <p className="text-xs text-white/40 font-mono mt-0.5">
                    Cod: {selected.reservationCode || selected.id}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <Badge className={`${statusColors[selected.status] || 'bg-white/10 text-white'} px-3 py-1 text-xs font-black uppercase rounded-full border`}>
                    {statusLabels[selected.status] || selected.status}
                  </Badge>
                  <Badge className={`${paymentStatusColors[selected.paymentStatus || 'unpaid']} text-[9px] px-2 py-0.5 rounded-lg border-0`}>
                    {paymentStatusLabels[selected.paymentStatus || 'unpaid']}
                  </Badge>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setEditForm(buildEditForm(selected));
                      setEditingOrder(!editingOrder);
                    }}
                    className="mt-1 h-8 rounded-lg bg-white/10 px-3 text-[10px] font-black uppercase text-white hover:bg-brand-yellow hover:text-brand-black"
                  >
                    <Edit3 className="mr-1.5 h-3.5 w-3.5" />
                    {editingOrder ? 'Ver detalle' : 'Editar pedido'}
                  </Button>
                </div>
              </DialogHeader>

              <div className="p-3 space-y-4 sm:p-6">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 sm:gap-6 items-start">
                {/* COLUMNA IZQUIERDA: Detalles del Alquiler */}
                <div className="md:col-span-7 space-y-4">
                  {/* Customer Information Card */}
                  <div className="bg-black/40 p-4 rounded-2xl border border-white/5 space-y-3">
                    <h4 className="text-[10px] text-brand-yellow font-black uppercase tracking-widest flex items-center gap-1 mb-1">
                      <ShieldCheck className="w-3.5 h-3.5" /> Datos del Cliente
                    </h4>
                    
                    {(() => {
                      const matchingCustomer = customers.find(
                        c => comparePhones(c.phone, selected.customerPhone) || 
                             compareCIs(c.ci, selected.customerCI)
                      );
                      
                      return (
                        <div className="flex items-center gap-4">
                          {matchingCustomer?.autofotoUrl ? (
                            <a href={matchingCustomer.autofotoUrl} target="_blank" rel="noreferrer" className="shrink-0 group/avatar">
                              <div className="w-14 h-14 rounded-full overflow-hidden border-2 border-brand-yellow/30 bg-black/40 shadow-lg relative">
                                <img src={matchingCustomer.autofotoUrl} className="w-full h-full object-cover group-hover/avatar:scale-110 transition-transform duration-300" alt="Selfie" />
                                <div className="absolute inset-0 bg-black/20 opacity-0 group-hover/avatar:opacity-100 transition-opacity flex items-center justify-center">
                                  <ExternalLink className="w-3 h-3 text-white" />
                                </div>
                              </div>
                            </a>
                          ) : (
                            <div className="w-14 h-14 rounded-full bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
                              <ShieldCheck className="w-6 h-6 text-white/30" />
                            </div>
                          )}
                          <div className="flex-1 min-w-0">
                            <p className="text-white font-extrabold text-base truncate leading-tight">{selected.customerName}</p>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-white/50 font-bold mt-1">
                              <span className="flex items-center gap-1.5 shrink-0">
                                <Phone className="w-3.5 h-3.5 text-white/30" /> {selected.customerPhone}
                              </span>
                              <span className="flex items-center gap-1.5 shrink-0">
                                <CreditCard className="w-3.5 h-3.5 text-white/30" /> CI: {selected.customerCI}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Expandable client profile search */}
                    {(() => {
                      const matchingCustomer = customers.find(
                        c => comparePhones(c.phone, selected.customerPhone) || 
                             compareCIs(c.ci, selected.customerCI)
                      );

                      if (!matchingCustomer) {
                        return (
                          <p className="text-[9px] text-white/20 italic mt-2 border-t border-white/5 pt-2">
                            Cliente no registrado en el sistema.
                          </p>
                        );
                      }

                      return (
                        <div className="border-t border-white/5 pt-2 mt-2 space-y-2">
                          <button
                            type="button"
                            onClick={() => setShowClientProfile(!showClientProfile)}
                            className="w-full flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-brand-yellow bg-brand-yellow/10 hover:bg-brand-yellow/20 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                          >
                            <span>{showClientProfile ? '▲ Ocultar Ficha Cliente' : '▼ Ver Ficha de Registro del Cliente'}</span>
                            <Badge className="bg-brand-yellow text-brand-black text-[8px] font-black border-0">REGISTRADO</Badge>
                          </button>

                          {showClientProfile && (
                            <div className="bg-black/30 p-3 rounded-xl space-y-3 mt-2 border border-white/5 animate-in slide-in-from-top duration-200">
                              {matchingCustomer.autofotoUrl && (
                                <div className="flex flex-col items-center">
                                  <p className="text-[8px] text-white/30 font-bold uppercase mb-1">Foto de Rostro</p>
                                  <div className="w-24 h-24 rounded-full overflow-hidden border border-brand-yellow/30 bg-black/40 shadow-md">
                                    <a href={matchingCustomer.autofotoUrl} target="_blank" rel="noreferrer">
                                      <img src={matchingCustomer.autofotoUrl} className="w-full h-full object-cover hover:scale-105 transition-transform" alt="selfie" />
                                    </a>
                                  </div>
                                </div>
                              )}
                              
                              <div className="grid grid-cols-1 gap-1 text-[11px] font-medium text-white/60">
                                {matchingCustomer.email && (
                                  <p>📧 <span className="font-bold text-white">Email:</span> {matchingCustomer.email}</p>
                                )}
                                {matchingCustomer.nacionalidad && (
                                  <p>🌍 <span className="font-bold text-white">Nac:</span> {matchingCustomer.nacionalidad} {matchingCustomer.departamento ? `(${matchingCustomer.departamento})` : ''}</p>
                                )}
                                {matchingCustomer.comoNosConociste && (
                                  <p>📢 <span className="font-bold text-white">Referencia:</span> {matchingCustomer.comoNosConociste}</p>
                                )}
                              </div>

                              {matchingCustomer.documentoUrl && (
                                <div className="flex flex-col items-center pt-2 border-t border-white/5 mt-1">
                                  <p className="text-[8px] text-white/30 font-bold uppercase mb-1">Documento de Identidad</p>
                                  {matchingCustomer.documentoUrl.toLowerCase().includes('.pdf') ? (
                                    <a 
                                      href={matchingCustomer.documentoUrl} 
                                      target="_blank" 
                                      rel="noreferrer" 
                                      className="inline-flex items-center gap-1.5 text-[9px] font-black uppercase tracking-widest text-brand-yellow bg-brand-yellow/10 hover:bg-brand-yellow/20 px-4 py-2 rounded-xl transition-all cursor-pointer"
                                    >
                                      📄 Ver Documento PDF
                                    </a>
                                  ) : (
                                    <div className="max-w-xs h-36 rounded-xl overflow-hidden border border-white/10 bg-black/40 shadow-inner">
                                      <a href={matchingCustomer.documentoUrl} target="_blank" rel="noreferrer">
                                        <img src={matchingCustomer.documentoUrl} className="w-full h-full object-contain hover:scale-105 transition-transform" alt="documento" />
                                      </a>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  {<div className="bg-black/40 p-4 rounded-2xl border border-white/5 space-y-2">
                    <h4 className="text-[10px] text-brand-yellow font-black uppercase tracking-widest">Custodia de identificación</h4>
                    {selected.items.map((row, index) => <section key={row.id} className="space-y-2 border-t border-white/10 pt-2">
                      <p className="text-xs font-bold text-white">{index + 1}. {row.productName}{row.selectedWheelSize ? ' · Aro ' + row.selectedWheelSize : ''}</p>
                      {row.freeTimeState === 'active' && <FreeTimeClock clockOffsetMs={clockOffsetMs} startedAtMs={row.startTimestamp} />}
                      {row.freeTimeState === 'closed' && <p className="text-xs text-white/70">Duración {formatElapsedHms(row.freeTimeElapsedMilliseconds)} · Bs. {(row.total || 0).toFixed(2)}</p>}
                      {row.documentCustodyNote && <p className="text-xs text-white/70">{row.documentCustodyNote}</p>}
                    <p className="text-xs text-white/70">Tipo: {row.documentCustodyType || 'pending'} · Estado: {row.documentCustodyStatus || 'pending'}</p>
                    {(!row.documentCustodyType || row.documentCustodyType === 'pending') && <label className="block text-xs text-white">Adjuntar fotografía privada
                      <input type="file" accept="image/jpeg,image/png,image/webp" disabled={custodySaving} className="block max-w-full text-xs" onChange={async event => {
                        const file = event.target.files?.[0]; event.target.value = '';
                        if (!file) return;
                        setCustodySaving(true);
                        try {
                          const documentId = await uploadRentalCustodyDocument(row.id, file);
                          setSelected({ ...selected, items: selected.items.map(item => item.id === row.id ? { ...item, documentCustodyType: 'digital', documentCustodyStatus: 'verified', rentalPrivateDocumentId: documentId } : item) });
                        } catch (error) { alert(error instanceof Error ? error.message : 'No se pudo guardar el documento.'); }
                        finally { setCustodySaving(false); }
                      }} />
                    </label>}
                    {row.rentalPrivateDocumentId && !row.rentalPrivateDocumentDeleted && <Button size="sm" disabled={custodySaving} onClick={async () => {
                      const popup = window.open('', '_blank');
                      if (!popup) { alert('Permite ventanas emergentes para abrir el documento privado.'); return; }
                      popup.opener = null;
                      setCustodySaving(true);
                      try {
                        const result = await httpsCallable<{ rentalId: string }, { url: string }>(functions, 'getRentalCustodyDocument')({ rentalId: row.id });
                        if (result.data.url.startsWith('data:image/')) {
                          const image = popup.document.createElement('img');
                          image.alt = 'Documento privado'; image.style.maxWidth = '100%'; image.src = result.data.url;
                          popup.document.body.appendChild(image);
                        } else popup.location.href = result.data.url;
                      } catch (error) { popup.close(); alert(error instanceof Error ? error.message : 'No se pudo abrir el documento.'); }
                      finally { setCustodySaving(false); }
                    }}>Ver documento privado</Button>}
                    {row.rentalPrivateDocumentId && !row.rentalPrivateDocumentDeleted && row.documentCustodyStatus !== 'returned' && <Button size="sm" disabled={custodySaving} onClick={async () => {
                      if (!confirm('¿Confirmas el cierre de custodia de este documento?')) return;
                      setCustodySaving(true);
                      try {
                        await httpsCallable(functions, 'closeRentalCustodyDocument')({ rentalId: row.id });
                        setSelected({ ...selected, items: selected.items.map(item => item.id === row.id ? { ...item, documentCustodyStatus: 'returned' } : item) });
                      } catch (error) { alert(error instanceof Error ? error.message : 'No se pudo cerrar la custodia.'); }
                      finally { setCustodySaving(false); }
                    }}>Cerrar custodia digital</Button>}
                    {row.rentalPrivateDocumentDeleted && <p className="text-xs text-white/60">Archivo eliminado; auditoría conservada.</p>}
                    {row.rentalPrivateDocumentId && !row.rentalPrivateDocumentDeleted && row.documentCustodyStatus === 'returned' && adminProfile?.role === 'admin' && <Button size="sm" disabled={custodySaving} onClick={async () => {
                      const reason = prompt('Motivo de eliminación, sin número de identidad:')?.trim();
                      if (!reason || !confirm('¿Eliminar esta fotografía privada? Se comprobará el plazo de conservación configurado.')) return;
                      setCustodySaving(true);
                      try {
                        await httpsCallable(functions, 'deleteRentalCustodyDocument')({ rentalId: row.id, reason, confirmed: true });
                        setSelected({ ...selected, items: selected.items.map(item => item.id === row.id ? { ...item, rentalPrivateDocumentDeleted: true } : item) });
                      } catch (error) { alert(error instanceof Error ? error.message : 'No se pudo eliminar el documento.'); }
                      finally { setCustodySaving(false); }
                    }}>Eliminar archivo privado</Button>}
                    <div className="flex flex-wrap gap-2">
                      {(row.documentCustodyType === 'physical' ? [row.documentCustodyStatus === 'returned' ? 'held' : 'returned']
                        : ['digital', 'exception'].includes(String(row.documentCustodyType)) ? [] : ['held', 'verified']).map(nextStatus => <Button key={nextStatus} size="sm" disabled={custodySaving} onClick={async () => {
                        const confirmed = nextStatus !== 'returned' || confirm('¿Confirmas que el documento físico fue devuelto al cliente?');
                        if (!confirmed) return;
                        setCustodySaving(true);
                        try {
                          await updateFreeTimeDocumentCustody({ sessionId: row.id, status: nextStatus as 'held' | 'returned' | 'verified', idempotencyKey: `doc_${crypto.randomUUID().replaceAll('-', '')}` });
                          const nextType = nextStatus === 'verified' ? 'digital' : 'physical';
                          const next = { ...selected, items: selected.items.map(item => item.id === row.id ? ({ ...item, documentCustodyType: nextType as Rental['documentCustodyType'], documentCustodyStatus: nextStatus as Rental['documentCustodyStatus'] }) : item) };
                          setSelected(next);
                        } catch (error) { alert(error instanceof Error ? error.message : 'No se pudo actualizar la custodia.'); }
                        finally { setCustodySaving(false); }
                      }} className="border border-white/10 bg-white/5 text-white hover:bg-white/10">{custodySaving ? 'Guardando…' : nextStatus === 'held' ? 'Registrar documento físico recibido' : nextStatus === 'returned' ? 'Marcar documento devuelto' : 'Verificar identificación digital'}</Button>)}
                    </div>
                    {row.documentCustodyType === 'digital' && !row.rentalPrivateDocumentId && <p className="text-[10px] text-white/50">La identificación digital se guarda en los archivos privados del cliente.</p>}
                    </section>)}
                    {selected.status === 'returned' && selected.items.some(row => row.documentCustodyStatus === 'held') &&
                      <p className="text-xs font-bold text-amber-200">Quedan documentos físicos en custodia.</p>}
                  </div>}

                  {/* Rental Products Snapshot Card */}
                  <div className="bg-black/40 p-4 rounded-2xl border border-white/5 space-y-3">
                    <h4 className="text-[10px] text-brand-yellow font-black uppercase tracking-widest flex items-center gap-1 mb-1">
                      <Calendar className="w-3.5 h-3.5" /> Equipamiento Alquilado
                    </h4>
                    <div className="space-y-3 font-sans">
                      {selected.items.map((item, index) => (
                        <div 
                          key={index} 
                          className="bg-[#141414] p-4 rounded-xl border border-white/5 hover:border-white/10 transition-all flex flex-col gap-2"
                        >
                          <div className="flex justify-between items-start gap-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-brand-yellow/10 text-brand-yellow font-black text-base border border-brand-yellow/20 shrink-0">
                                {item.quantity}x
                              </span>
                              <p className="text-white font-black text-base truncate leading-tight">
                                {item.productNameSnapshot || item.productName}
                              </p>
                            </div>
                            <span className="text-brand-yellow font-black text-base shrink-0">
                              Bs. {item.total}
                            </span>
                          </div>

                          {item.selectedWheelSize && (
                            <div className="mt-0.5">
                              <span className="inline-flex items-center gap-1 bg-brand-yellow/10 text-brand-yellow border border-brand-yellow/20 px-2 py-0.5 rounded-md text-[10px] font-black uppercase">
                                Aro {item.selectedWheelSize}
                              </span>
                            </div>
                          )}

                          {item.componentSelections && item.componentSelections.length > 0 && (
                            <div className="mt-2 pl-3 border-l-2 border-white/10 space-y-1.5">
                              <p className="text-[9px] text-white/30 font-black uppercase tracking-wider">
                                Componentes del Combo:
                              </p>
                              {item.componentSelections.map((cs, i) => {
                                const invItem = inventory.find(inv => inv.id === cs.inventoryItemId);
                                return (
                                  <p key={i} className="text-white/60 text-xs font-bold flex items-center gap-1.5">
                                    <span className="w-1.5 h-1.5 rounded-full bg-brand-yellow/50"></span>
                                    {invItem?.name || 'Item'} {cs.wheelSize ? `(Aro ${cs.wheelSize})` : ''}
                                  </p>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Calendar Schedule Grid */}
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="bg-[#141414] p-4 rounded-xl border border-white/5 flex flex-col justify-between">
                      <span className="text-[9.5px] text-white/30 font-black uppercase tracking-wider">📅 Fecha de Entrega</span>
                      <p className="text-white font-extrabold text-sm mt-1.5">{selected.items[0]?.date}</p>
                    </div>
                    <div className="bg-[#141414] p-4 rounded-xl border border-white/5 flex flex-col justify-between">
                      <span className="text-[9.5px] text-white/30 font-black uppercase tracking-wider">⏰ Hora Recogida</span>
                      <p className="text-white font-extrabold text-sm mt-1.5">{selected.items[0]?.pickupTime}</p>
                    </div>
                    <div className="bg-[#141414] p-4 rounded-xl border border-white/5 flex flex-col justify-between">
                      <span className="text-[9.5px] text-white/30 font-black uppercase tracking-wider">⌛ Duración</span>
                      <p className="text-white font-extrabold text-sm mt-1.5">{selected.freeTimeMode ? (selected.items[0]?.freeTimeState === 'active' ? <>En curso · <FreeTimeClock clockOffsetMs={clockOffsetMs} startedAtMs={selected.items[0]?.startTimestamp} /></> : formatElapsedHms(selected.items[0]?.freeTimeElapsedMilliseconds)) : selected.items[0]?.duration}</p>
                    </div>
                    <div className="bg-[#141414] p-4 rounded-xl border border-white/5 flex flex-col justify-between">
                      <span className="text-[9.5px] text-white/30 font-black uppercase tracking-wider">💳 Método Pago</span>
                      <p className="text-white font-extrabold text-sm mt-1.5">{paymentMethodsFor(selected).label}</p>
                    </div>
                  </div>

                  {/* Transportation Details (Delivery / Pickup Maps Link) */}
                  {(selected.deliveryService || selected.pickupService || selected.mapsLink) && (
                    <div className="bg-brand-yellow/10 p-4 rounded-2xl border border-brand-yellow/20 space-y-2 text-xs">
                      <p className="text-[9px] text-brand-yellow font-black uppercase tracking-wider font-maiandra">
                        Servicio de Transporte a Domicilio
                      </p>
                      <div className="space-y-1 text-white/90 font-medium font-sans">
                        {selected.deliveryService && (() => {
                          const deliveryItem = selected.items.find(item => item.productId === 'srv_delivery');
                          const price = deliveryItem ? deliveryItem.total : 0;
                          return (
                            <p className="flex items-center gap-1.5 font-bold">
                              🚚 Requiere Servicio de Entrega ({price > 0 ? `+Bs. ${price}` : 'Transporte pendiente de cotización'})
                            </p>
                          );
                        })()}
                        {selected.pickupService && (() => {
                          const pickupItem = selected.items.find(item => item.productId === 'srv_pickup');
                          const price = pickupItem ? pickupItem.total : 0;
                          return (
                            <p className="flex items-center gap-1.5 font-bold">
                              🔄 Requiere Servicio de Recojo ({price > 0 ? `+Bs. ${price}` : 'Transporte pendiente de cotización'})
                            </p>
                          );
                        })()}
                        {selected.mapsLink ? (
                          <div className="pt-1.5">
                            <a 
                              href={selected.mapsLink} 
                              target="_blank" 
                              rel="noreferrer" 
                              className="text-brand-yellow hover:underline font-black flex items-center gap-1.5 bg-brand-yellow/20 px-3.5 py-2 rounded-xl w-fit transition-transform active:scale-95"
                            >
                              📍 Ver Dirección en Google Maps <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        ) : (
                          <p className="text-white/30 italic text-[11px] mt-1">Sin enlace de ubicación registrado.</p>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Payment proof */}
                  <div className="bg-black/40 p-4 rounded-2xl border border-white/5 space-y-1">
                    <p className="text-[9px] text-white/30 font-bold uppercase">Comprobante de Pago QR</p>
                    {selected.paymentProofUrl ? (
                      <a 
                        href={selected.paymentProofUrl} 
                        target="_blank" 
                        rel="noreferrer" 
                        className="text-brand-yellow font-bold text-xs flex items-center gap-1 hover:underline mt-1"
                      >
                        Ver Comprobante Guardado <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    ) : (
                      <p className="text-white/30 text-xs font-bold italic mt-0.5">
                        Sin comprobante digital cargado.
                      </p>
                    )}
                  </div>

                  {/* Notes if any */}
                  {selected.notes && (
                    <div className="bg-black/40 p-4 rounded-2xl border border-white/5">
                      <p className="text-[9px] text-white/30 font-bold uppercase mb-1">Notas / Instrucciones Especiales</p>
                      <p className="text-white/60 text-xs italic">{selected.notes}</p>
                    </div>
                  )}

                  {selected.returnConditionNotes && (
                    <div className="bg-amber-500/10 p-4 rounded-2xl border border-amber-500/20">
                      <p className="text-[9px] text-amber-400 font-bold uppercase mb-1">Reporte de Devolución</p>
                      <p className="text-amber-200/80 text-xs">{selected.returnConditionNotes}</p>
                    </div>
                  )}

                </div>

                {/* COLUMNA DERECHA: Edición y Acciones */}
                <div className="md:col-span-5 space-y-4">
                  {isPastDue(selected) && (
                    <div className="bg-red-500/10 p-4 rounded-2xl border border-red-500/20 text-xs text-red-400 space-y-1">
                      <p className="font-extrabold uppercase flex items-center gap-1.5 animate-pulse">
                        🚨 Plazo de Alquiler Vencido
                      </p>
                      <p className="font-medium text-[11px] text-red-300/80 leading-normal">
                        El tiempo programado de este alquiler ha terminado. Recibe las bicicletas e ítems y haz clic en **"Registrar Devolución"** abajo para reintegrar los productos al stock.
                      </p>
                    </div>
                  )}

                  {editingOrder && editForm && (
                    <fieldset disabled={Boolean(busyActionByGroup[selected.id])} className="bg-brand-yellow/10 p-4 rounded-2xl border border-brand-yellow/25 space-y-4 disabled:opacity-70">
                      <h4 className="text-[10px] text-brand-yellow font-black uppercase tracking-widest flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> Editar pedido del cliente
                      </h4>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <p className="text-[9px] text-white/35 font-bold uppercase mb-1">Nueva fecha</p>
                          <Input
                            type="date"
                            value={editForm.date}
                            onChange={e => setEditForm(prev => prev ? { ...prev, date: e.target.value } : prev)}
                            className="h-10 rounded-xl bg-black/35 border-white/10 text-white text-xs font-bold"
                          />
                        </div>
                        <div>
                          <p className="text-[9px] text-white/35 font-bold uppercase mb-1">Hora</p>
                          <Input
                            type="time"
                            value={editForm.pickupTime}
                            onChange={e => setEditForm(prev => prev ? { ...prev, pickupTime: e.target.value } : prev)}
                            className="h-10 rounded-xl bg-black/35 border-white/10 text-white text-xs font-bold"
                          />
                        </div>
                        <div>
                          <p className="text-[9px] text-white/35 font-bold uppercase mb-1">Duración</p>
                          <select
                            value={editForm.duration}
                            onChange={e => handleEditDurationChange(e.target.value)}
                            className="h-10 w-full rounded-xl border border-white/10 bg-black/35 px-2 text-xs font-bold text-white outline-none"
                          >
                            {['1 hora', '2 horas', '3 horas', '4 horas', '8 horas', '24 horas', '1 semana', '1 mes'].map(value => (
                              <option key={value} value={value}>{value}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <p className="text-[9px] text-white/35 font-bold uppercase">Bicicletas / productos</p>
                        
                        {editForm.items.map(editable => (
                          <div key={editable.id} className="grid grid-cols-1 gap-2 rounded-xl border border-white/5 bg-black/25 p-3 sm:grid-cols-[1fr_auto_auto] sm:items-center">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-black text-white">{editable.productName}</p>
                              
                              <div className="flex items-center gap-1.5 mt-0.5">
                                {(() => {
                                  const invItem = inventory.find(inv => inv.id === editable.productId);
                                  if (invItem && invItem.hasWheelSizes && invItem.wheelSizes && invItem.wheelSizes.length > 0) {
                                    return (
                                      <select
                                        value={editable.selectedWheelSize}
                                        onChange={e => updateEditItem(editable.id, { selectedWheelSize: e.target.value })}
                                        className="h-6 rounded bg-black/40 border border-white/10 px-1 text-[9px] font-bold text-white outline-none"
                                      >
                                        {invItem.wheelSizes.map(w => (
                                          <option key={w.size} value={w.size}>Aro {w.size}</option>
                                        ))}
                                      </select>
                                    );
                                  }
                                  return (
                                    <p className="text-[9px] font-bold uppercase text-white/30">
                                      {editable.selectedWheelSize ? `Aro ${editable.selectedWheelSize}` : 'Sin aro'}
                                    </p>
                                  );
                                })()}
                                
                                {editable.isNew && (
                                  <Badge className="bg-brand-yellow/20 text-brand-yellow text-[8px] font-black uppercase rounded py-0 border-0">Nuevo</Badge>
                                )}
                              </div>
                            </div>
                            
                            <div className="flex items-center gap-2">
                              <Button type="button" size="icon" className="h-8 w-8 rounded-lg bg-white/10 text-white hover:bg-white/20" onClick={() => updateEditItem(editable.id, { quantity: Math.max(1, editable.quantity - 1) })}>
                                <Minus className="h-3.5 w-3.5" />
                              </Button>
                              <span className="w-8 text-center text-sm font-black text-white">{editable.quantity}</span>
                              <Button type="button" size="icon" className="h-8 w-8 rounded-lg bg-brand-yellow text-brand-black hover:bg-brand-yellow-light" onClick={() => updateEditItem(editable.id, { quantity: editable.quantity + 1 })}>
                                <Plus className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                            
                            <div className="flex items-center gap-2 justify-between sm:justify-start w-full sm:w-auto">
                              <div className="flex items-center gap-1">
                                <span className="text-[10px] font-black uppercase text-white/35">Bs.</span>
                                <Input
                                  type="number"
                                  min="0"
                                  value={editable.total}
                                  onChange={e => updateEditItem(editable.id, { total: Math.max(0, Number(e.target.value) || 0) })}
                                  className="h-9 w-16 rounded-lg bg-black/35 border-white/10 text-white text-xs font-bold"
                                />
                              </div>
                              
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                                onClick={() => removeEditItem(editable.id)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Search and add new item to edit form */}
                      <div className="space-y-2 border-t border-white/5 pt-3 mt-2">
                        <p className="text-[9px] text-brand-yellow font-black uppercase tracking-wider">
                          Agregar producto al alquiler
                        </p>
                        <div className="relative">
                          <Input
                            placeholder="Buscar por nombre (ej. Mountain Bike, Casco...)"
                            value={searchProductQuery}
                            onChange={e => setSearchProductQuery(e.target.value)}
                            className="h-9 rounded-xl bg-black/40 border-white/10 text-white text-xs font-bold pl-8"
                          />
                          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-white/30" />
                        </div>

                        {searchProductQuery.trim().length > 0 && (() => {
                          const query = searchProductQuery.toLowerCase();
                          const matchingInventory = inventory.filter(item => 
                            item.active && 
                            item.availableForRental && 
                            item.name.toLowerCase().includes(query) &&
                            !editForm.items.some(editItem => editItem.productId === item.id)
                          );

                          const matchingCombos = combos.filter(combo => 
                            combo.name.toLowerCase().includes(query) &&
                            !editForm.items.some(editItem => editItem.productId === combo.id)
                          );

                          if (matchingInventory.length === 0 && matchingCombos.length === 0) {
                            return (
                              <p className="text-[10px] text-white/30 italic py-1 pl-1">
                                No se encontraron productos disponibles.
                              </p>
                            );
                          }

                          return (
                            <div className="max-h-40 overflow-y-auto border border-white/5 bg-black/40 rounded-xl divide-y divide-white/5 p-1">
                              {matchingCombos.map(combo => (
                                <div key={combo.id} className="flex items-center justify-between p-2 text-xs">
                                  <div>
                                    <p className="font-bold text-white">{combo.name}</p>
                                    <p className="text-[9px] text-brand-yellow font-bold uppercase">Combo</p>
                                  </div>
                                  <Button
                                    type="button"
                                    size="sm"
                                    className="h-7 rounded-lg bg-brand-yellow text-brand-black font-black uppercase text-[10px] px-2.5 cursor-pointer"
                                    onClick={() => {
                                      const price = calculatePrice('combo', combo.id, editForm.duration, 1);
                                      setEditForm(prev => {
                                        if (!prev) return prev;
                                        return {
                                          ...prev,
                                          items: [
                                            ...prev.items,
                                            {
                                              id: 'new_' + Math.random().toString(36).substring(2, 9),
                                              isNew: true,
                                              productId: combo.id,
                                              productName: combo.name,
                                              productType: 'combo',
                                              quantity: 1,
                                              total: price
                                            }
                                          ]
                                        };
                                      });
                                      setSearchProductQuery('');
                                    }}
                                  >
                                    + Agregar
                                  </Button>
                                </div>
                              ))}

                              {matchingInventory.map(item => (
                                <div key={item.id} className="flex flex-col p-2 gap-1 text-xs">
                                  <div className="flex items-center justify-between">
                                    <div>
                                      <p className="font-bold text-white">{item.name}</p>
                                      <p className="text-[9px] text-white/40 font-bold uppercase">
                                        {item.itemType === 'bike' ? 'Bicicleta' : 'Accesorio'} {item.category ? `• ${item.category}` : ''}
                                      </p>
                                    </div>
                                    <Button
                                      type="button"
                                      size="sm"
                                      className="h-7 rounded-lg bg-brand-yellow text-brand-black font-black uppercase text-[10px] px-2.5 cursor-pointer"
                                      onClick={() => {
                                        const price = calculatePrice('single', item.id, editForm.duration, 1);
                                        setEditForm(prev => {
                                          if (!prev) return prev;
                                          return {
                                            ...prev,
                                            items: [
                                              ...prev.items,
                                              {
                                                id: 'new_' + Math.random().toString(36).substring(2, 9),
                                                isNew: true,
                                                productId: item.id,
                                                productName: item.name,
                                                productType: 'single',
                                                selectedWheelSize: item.hasWheelSizes && item.wheelSizes && item.wheelSizes.length > 0 ? item.wheelSizes[0].size : '',
                                                quantity: 1,
                                                total: price
                                              }
                                            ]
                                          };
                                        });
                                        setSearchProductQuery('');
                                      }}
                                    >
                                      + Agregar
                                    </Button>
                                  </div>

                                  {item.hasWheelSizes && item.wheelSizes && item.wheelSizes.length > 0 && (
                                    <div className="flex items-center gap-1.5 pl-1.5 border-l border-white/10 mt-0.5">
                                      <span className="text-[9px] text-white/30 font-bold uppercase">Medidas:</span>
                                      <span className="text-[10px] text-white/70 font-semibold bg-white/5 px-2 py-0.5 rounded border border-white/5">
                                        Aros disp: {item.wheelSizes.map(w => w.size).join(', ')}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex items-center gap-2 rounded-xl bg-black/25 p-3 text-xs font-bold text-white/70 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={editForm.deliveryService}
                            onChange={e => setEditForm(prev => prev ? { ...prev, deliveryService: e.target.checked } : prev)}
                          />
                          Entrega a domicilio
                        </label>
                        <label className="flex items-center gap-2 rounded-xl bg-black/25 p-3 text-xs font-bold text-white/70 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={editForm.pickupService}
                            onChange={e => setEditForm(prev => prev ? { ...prev, pickupService: e.target.checked } : prev)}
                          />
                          Recojo a domicilio
                        </label>
                      </div>

                      <Input
                        placeholder="Nuevo enlace de Google Maps"
                        value={editForm.mapsLink}
                        onChange={e => setEditForm(prev => prev ? { ...prev, mapsLink: e.target.value } : prev)}
                        className="h-10 rounded-xl bg-black/35 border-white/10 text-white text-xs font-bold"
                      />

                      <textarea
                        placeholder="Notas del pedido, cambios o instrucciones"
                        value={editForm.notes}
                        onChange={e => setEditForm(prev => prev ? { ...prev, notes: e.target.value } : prev)}
                        className="min-h-20 w-full rounded-xl border border-white/10 bg-black/35 px-3 py-2 text-xs font-bold text-white outline-none focus:border-brand-yellow"
                      />

                      <Button
                        type="button"
                        onClick={handleSaveEditedGroup}
                        className="h-11 w-full rounded-xl bg-brand-yellow text-xs font-black uppercase text-brand-black hover:bg-brand-yellow-light cursor-pointer"
                      >
                        <Save className="mr-2 h-4 w-4" /> {busyActionByGroup[selected.id] === 'edit' ? 'Guardando…' : 'Guardar cambios del pedido'}
                      </Button>
                    </fieldset>
                  )}

                  {/* Total amount header */}
                  <div className="bg-brand-yellow text-brand-black p-5 rounded-2xl text-center shadow-lg">
                    <p className="text-[10px] font-black uppercase tracking-wider mb-1">Monto Total Estimado</p>
                    <p className="text-4xl font-black">Bs. {selected.total}</p>
                    {selected.lateFee && selected.lateFee > 0 ? (
                      <p className="text-[10px] font-black uppercase mt-1 text-red-900">
                        (Incluye Bs. {selected.lateFee} de recargo por retraso)
                      </p>
                    ) : null}
                  </div>

                  {/* Action buttons inside Modal */}
                  <div className="flex gap-2 pt-2 flex-wrap font-sans">
                    {(selected.status === 'pending' || selected.status === 'Pendiente') && (
                      <Button 
                        className="flex-1 h-11 bg-green-600 hover:bg-green-700 text-white font-black rounded-xl text-xs uppercase cursor-pointer" 
                        disabled={Boolean(busyActionByGroup[selected.id])}
                        onClick={async () => { if (await handleConfirmGroup(selected)) setSelected(null); }}
                      >
                        {busyActionByGroup[selected.id] === 'confirm' ? 'Confirmando…' : 'Confirmar Reserva'}
                      </Button>
                    )}

                    {(selected.status === 'confirmed' || selected.status === 'Confirmado') && (
                      <Button 
                        className="flex-1 h-11 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl text-xs uppercase cursor-pointer" 
                        disabled={Boolean(busyActionByGroup[selected.id])}
                        onClick={() => { handleDeliverGroup(selected); }}
                      >
                        {busyActionByGroup[selected.id] === 'deliver' ? 'Entregando…' : 'Marcar como Entregado'}
                      </Button>
                    )}

                    {(
                      <Button 
                        className="flex-1 h-11 bg-blue-600 hover:bg-blue-700 text-white font-black rounded-xl text-xs uppercase cursor-pointer" 
                        disabled={Boolean(busyActionByGroup[selected.id])}
                        onClick={() => openPaymentDialog(selected)}
                      >
                        {busyActionByGroup[selected.id] === 'payment' ? 'Registrando…' : 'Caja / Registrar Pago'}
                      </Button>
                    )}

                    {(selected.status === 'pending' || selected.status === 'Pendiente' || selected.status === 'confirmed' || selected.status === 'Confirmado') && (
                      <Button 
                        className="flex-1 h-11 bg-red-600 hover:bg-red-700 text-white font-black rounded-xl text-xs uppercase cursor-pointer" 
                        disabled={Boolean(busyActionByGroup[selected.id])}
                        onClick={() => { handleCancelGroup(selected); }}
                      >
                        {busyActionByGroup[selected.id] === 'cancel' ? 'Cancelando…' : 'Cancelar Alquiler'}
                      </Button>
                    )}

                    {(selected.status === 'delivered' || selected.status === 'Entregado') && (
                      <Button 
                        className="flex-1 h-11 bg-blue-500 hover:bg-blue-600 text-white font-black rounded-xl text-xs uppercase cursor-pointer" 
                        onClick={() => { openReturnDialog(selected); }}
                      >
                        Registrar Devolución
                      </Button>
                    )}

                    <Button 
                      variant="ghost" 
                      disabled={Boolean(busyActionByGroup[selected.id])}
                      className="w-full h-10 text-white/40 font-bold hover:bg-white/5 hover:text-white rounded-xl text-xs uppercase mt-2 cursor-pointer" 
                      onClick={() => setSelected(null)}
                    >
                      Cerrar Detalle
                    </Button>
                  </div>
                </div>
              </div>
              <section aria-label="Cronología y auditoría" className="rounded-2xl border border-white/10 bg-black/25 p-3 text-xs text-white/75 sm:p-4">
                <h3 className="mb-2 text-[10px] font-black uppercase tracking-wider text-brand-yellow">Cronología y auditoría · hora de Bolivia</h3>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  <p>Creado: {formatDateTime(selected.createdAt)}</p>
                  <p>Actualizado: {formatDateTime(selected.updatedAt)}</p>
                  {selected.deliveredAt && <p className="text-emerald-300">Entregado: {formatDateTime(selected.deliveredAt)}</p>}
                  {selected.returnedAt && <p className="text-blue-300">Devuelto: {formatDateTime(selected.returnedAt)}</p>}
                  {selected.freeTimeMode && selected.items[0]?.freeTimeStartedAt && <p>Tiempo Libre iniciado: {formatDateTime(selected.items[0].freeTimeStartedAt)}</p>}
                  {selected.freeTimeMode && selected.items[0]?.returnedAt && <p>Tiempo Libre finalizado: {formatDateTime(selected.items[0].returnedAt)} · {formatElapsedHms(selected.items[0].freeTimeElapsedMilliseconds)}</p>}
                  {selected.lastUpdatedBy && <p className="text-brand-yellow/80">Modificado por última vez por: {selected.lastUpdatedBy}</p>}
                </div>
              </section>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Manual Rental Creation Dialog */}
      <Dialog open={newRentalModalOpen} onOpenChange={open => { setNewRentalModalOpen(open); if (!open) setMobileCartOpen(false); }}>
        <DialogContent showCloseButton={false} className="flex h-[calc(100dvh-1rem)] max-h-[94dvh] w-[calc(100vw-1rem)] flex-col gap-0 overflow-hidden rounded-2xl border-white/10 bg-brand-charcoal p-3 font-sans text-white select-none sm:h-[92dvh] sm:w-[96vw] sm:max-w-[1600px] sm:rounded-3xl sm:p-5 lg:p-6">
          <DialogHeader className="mb-3 shrink-0 border-b border-white/10 pb-3 sm:mb-4 sm:pb-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <DialogTitle className="text-xl sm:text-2xl font-black text-white flex items-center gap-2">
                <CalendarClock className="w-6 h-6 text-brand-yellow" />
                Nuevo Alquiler Directo
              </DialogTitle>
              {/* Segmented Flow Toggle */}
              <div className="flex min-w-0 items-center gap-2 sm:w-auto w-full">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5 rounded-2xl border border-white/10 bg-black/40 p-1">
                  <button
                  type="button"
                  onClick={() => {
                    setNewRentalFlow('immediate');
                    setIsFreeTime(false);
                    setNewRentalCustomerMode('existing');
                    setNewRentalForm(prev => ({
                      ...prev,
                      date: toBoliviaDateString(),
                      pickupTime: new Date().toTimeString().slice(0, 5),
                      status: 'confirmed',
                    }));
                  }}
                  className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                    newRentalFlow === 'immediate'
                      ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20'
                      : 'text-white/60 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <Bike className="w-4 h-4" />
                  <span>Atención Inmediata</span>
                  </button>
                  <button
                  type="button"
                  onClick={() => {
                    setNewRentalFlow('future');
                    setIsFreeTime(false);
                    if (newRentalCustomerMode === 'pending') setNewRentalCustomerMode('existing');
                    setNewRentalForm(prev => ({
                      ...prev,
                      status: 'confirmed',
                    }));
                  }}
                  className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                    newRentalFlow === 'future'
                      ? 'bg-brand-yellow text-brand-black shadow-lg shadow-brand-yellow/20'
                      : 'text-white/60 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <CalendarClock className="w-4 h-4" />
                  <span>Reserva Futura</span>
                  </button>
                </div>
                <Button type="button" variant="ghost" onClick={() => setNewRentalModalOpen(false)} className="h-10 shrink-0 px-3 text-xs font-bold text-white/70 hover:bg-white/10 hover:text-white">Cerrar</Button>
              </div>
            </div>
          </DialogHeader>

          {/* Steps Progress Indicator */}
          <div className={`mb-3 grid shrink-0 ${newRentalFlow === 'immediate' ? 'grid-cols-2' : 'grid-cols-4'} gap-2 sm:mb-4`}>
            {(newRentalFlow === 'immediate' ? [
              { step: 1, label: '1. Productos y datos' },
              { step: 2, label: '2. Confirmación y entrega' },
            ] : [
              { step: 1, label: '1. Productos' },
              { step: 2, label: '2. Tiempos' },
              { step: 3, label: '3. Cliente' },
              { step: 4, label: '4. Confirmación' }
            ]).map(s => (
              <div
                key={s.step}
                className={`py-2 text-center rounded-xl text-[10px] font-black uppercase tracking-wider border transition-all ${
                  newRentalStep === s.step
                    ? 'bg-brand-yellow text-brand-black border-brand-yellow shadow-[0_4px_15px_rgba(255,210,0,0.15)]'
                    : newRentalStep > s.step
                      ? 'bg-brand-yellow/10 text-brand-yellow border-brand-yellow/20'
                      : 'bg-black/20 text-white/40 border-white/5'
                }`}
              >
                {s.label}
              </div>
            ))}
          </div>

          {/* Steps Content */}
          <div className={`min-h-0 flex-1 ${newRentalStep === 1 ? 'overflow-hidden' : 'overflow-y-auto overscroll-contain'}`}>
            {newRentalStep === 1 && renderStep1()}
            {newRentalStep === 2 && (newRentalFlow === 'immediate' ? renderStep4() : renderStep2())}
            {newRentalFlow === 'future' && newRentalStep === 3 && renderStep3()}
            {newRentalFlow === 'future' && newRentalStep === 4 && renderStep4()}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(pendingCustomerLinkCode)} onOpenChange={open => { if (!open && !linkCustomerSaving) setPendingCustomerLinkCode(''); }}>
        <DialogContent className="max-h-[88dvh] max-w-lg overflow-y-auto border-slate-300 bg-white p-5 text-slate-900 shadow-2xl sm:p-6">
          <DialogHeader>
            <DialogTitle className="text-xl font-black text-slate-950">Completar cliente · {pendingCustomerLinkCode}</DialogTitle>
            <p className="text-sm leading-relaxed text-slate-600">La operación ya está registrada y entregada. Asocia una ficha existente o crea una ficha interna con los datos reales que te proporcione el cliente.</p>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-100 p-1">
            <Button type="button" variant={linkCustomerMode === 'existing' ? 'default' : 'ghost'} onClick={() => setLinkCustomerMode('existing')} className={linkCustomerMode === 'existing' ? 'bg-brand-yellow font-black text-brand-black' : 'text-slate-700 hover:bg-white hover:text-slate-950'}>Cliente existente</Button>
            <Button type="button" variant={linkCustomerMode === 'new' ? 'default' : 'ghost'} onClick={() => setLinkCustomerMode('new')} className={linkCustomerMode === 'new' ? 'bg-brand-yellow font-black text-brand-black' : 'text-slate-700 hover:bg-white hover:text-slate-950'}>Crear ficha</Button>
          </div>
          {linkCustomerMode === 'existing' ? (
            <div className="space-y-3">
              <Button type="button" variant="outline" onClick={() => openCustomerPicker('link', linkCustomerData.phone)} className="h-11 w-full border-slate-300 bg-white font-bold text-slate-900 hover:bg-slate-100 hover:text-slate-950">
                {linkCustomerId ? 'Cambiar ficha seleccionada' : 'Seleccionar cliente de la lista'}
              </Button>
              {linkCustomerId && (() => { const customer = customers.find(candidate => candidate.id === linkCustomerId); return customer ? <div className="rounded-lg border border-slate-300 bg-white p-3 text-sm text-slate-900"><strong>{customer.name}</strong><p className="mt-1 text-xs text-slate-700">Tel. {customer.phone} · {getCustomerOrigin(customer) === 'web' ? 'Cliente web' : getCustomerOrigin(customer) === 'manual' ? 'Registrado en tienda' : 'Origen no determinado'}</p>{customer.store && <p className="mt-1 text-xs text-slate-700">Sucursal: {customer.store}</p>}</div> : null; })()}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs font-bold text-slate-800">Nombre completo *<Input aria-label="Nombre completo del cliente" placeholder="Nombre completo" value={linkCustomerData.name} onChange={event => setLinkCustomerData({ ...linkCustomerData, name: event.target.value })} className="border-slate-300 bg-white text-slate-950 placeholder:text-slate-500 focus-visible:ring-amber-500" /></label>
              <label className="space-y-1 text-xs font-bold text-slate-800">Teléfono *<Input aria-label="Teléfono del cliente" placeholder="Teléfono" value={linkCustomerData.phone} onChange={event => setLinkCustomerData({ ...linkCustomerData, phone: event.target.value })} className="border-slate-300 bg-white text-slate-950 placeholder:text-slate-500 focus-visible:ring-amber-500" /></label>
              <label className="space-y-1 text-xs font-bold text-slate-800">CI (opcional)<Input aria-label="CI del cliente" placeholder="Solo si está disponible" value={linkCustomerData.ci} onChange={event => setLinkCustomerData({ ...linkCustomerData, ci: event.target.value })} className="border-slate-300 bg-white text-slate-950 placeholder:text-slate-500 focus-visible:ring-amber-500" /></label>
              <label className="space-y-1 text-xs font-bold text-slate-800">Correo opcional<Input aria-label="Correo del cliente" type="email" placeholder="No requiere verificación" value={linkCustomerData.email} onChange={event => setLinkCustomerData({ ...linkCustomerData, email: event.target.value })} className="border-slate-300 bg-white text-slate-950 placeholder:text-slate-500 focus-visible:ring-amber-500" /></label>
              <label className="space-y-1 text-xs font-bold text-slate-800">Nacionalidad (opcional)<Input aria-label="Nacionalidad del cliente" placeholder="Nacionalidad" value={linkCustomerData.nacionalidad} onChange={event => setLinkCustomerData({ ...linkCustomerData, nacionalidad: event.target.value })} className="border-slate-300 bg-white text-slate-950 placeholder:text-slate-500 focus-visible:ring-amber-500" /></label>
              <label className="space-y-1 text-xs font-bold text-slate-800">Departamento (opcional)<Input aria-label="Departamento del cliente" placeholder="Departamento" value={linkCustomerData.departamento} onChange={event => setLinkCustomerData({ ...linkCustomerData, departamento: event.target.value })} className="border-slate-300 bg-white text-slate-950 placeholder:text-slate-500 focus-visible:ring-amber-500" /></label>
              {!linkCustomerData.ci.trim() && <p className="col-span-full rounded-lg bg-amber-50 p-2 text-xs font-semibold text-amber-900">La ficha quedará incompleta hasta añadir el CI. No se inventarán datos.</p>}
              <div className="col-span-full space-y-2 rounded-xl border border-slate-300 bg-slate-50 p-3">
                <p className="text-xs font-bold text-slate-800">Fotos privadas opcionales · JPG, PNG o WebP · máximo 10 MB comprimidas</p>
                <p className="text-[11px] text-slate-600">No se generan enlaces públicos. Solo Administración autorizada de la sucursal puede consultar estos archivos.</p>
                {([['autofoto', 'Foto de rostro'], ['documento', 'CI anverso'], ['documentoReverso', 'CI reverso']] as const).map(([label, title]) => (
                  <label key={label} className="flex flex-col gap-1 text-xs font-semibold text-slate-800 sm:flex-row sm:items-center sm:justify-between">
                    <span>{title} (opcional)</span>
                    <input aria-label={title} type="file" accept="image/jpeg,image/png,image/webp" onChange={event => setLinkCustomerFiles(current => ({ ...current, [label]: event.target.files?.[0] || null }))}
                      className="max-w-full text-xs text-slate-800 file:mr-2 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:py-2 file:font-bold file:text-slate-800 hover:file:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500" />
                    {linkCustomerFiles[label] && <span className="truncate text-[10px] text-slate-600">{linkCustomerFiles[label]?.name}</span>}
                  </label>
                ))}
              </div>
            </div>
          )}
          {linkCustomerError && <div role="alert" className="space-y-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"><p>{linkCustomerError}</p>{linkCustomerMode === 'new' && /Ya existe una ficha con ese (teléfono|CI)/i.test(linkCustomerError) && <Button type="button" variant="outline" onClick={() => openCustomerPicker('link', linkCustomerData.phone || linkCustomerData.ci)} className="border-red-300 bg-white text-red-900 hover:bg-red-100">Seleccionar ficha existente</Button>}</div>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="outline" disabled={linkCustomerSaving} onClick={() => setPendingCustomerLinkCode('')} className="flex-1 border-slate-300 bg-white text-slate-900 hover:bg-slate-100 hover:text-slate-950">Registrar después</Button>
            <Button type="button" disabled={linkCustomerSaving || (linkCustomerMode === 'existing' ? !linkCustomerId : !linkCustomerData.name.trim() || !linkCustomerData.phone.trim())} onClick={async () => {
              setLinkCustomerSaving(true);
              setLinkCustomerError('');
              let linkedCustomerId = linkedCustomerForPending?.reservationCode === pendingCustomerLinkCode ? linkedCustomerForPending.customerId : '';
              try {
                if (!linkedCustomerId) {
                  const customer = linkCustomerMode === 'existing' ? { id: linkCustomerId } : linkCustomerData;
                  const result = await associateManualRentalCustomer(pendingCustomerLinkCode, customer);
                  linkedCustomerId = result.customerId;
                  setLinkedCustomerForPending({ reservationCode: pendingCustomerLinkCode, customerId: linkedCustomerId });
                }
                if (linkCustomerMode === 'new') {
                  for (const label of ['autofoto', 'documento', 'documentoReverso'] as const) {
                    const file = linkCustomerFiles[label];
                    if (!file) continue;
                    await uploadManualCustomerPrivateFile(linkedCustomerId, label, file);
                    setLinkCustomerFiles(current => ({ ...current, [label]: null }));
                  }
                }
                alert(`Cliente asociado al alquiler ${pendingCustomerLinkCode}.`);
                setPendingCustomerLinkCode('');
                setLinkedCustomerForPending(null);
              } catch (error) {
                const message = error instanceof Error ? error.message : 'No se pudo asociar el cliente.';
                setLinkCustomerError(linkedCustomerId
                  ? `La ficha quedó asociada al alquiler, pero no se pudieron guardar todos los archivos privados. ${message} Puedes reintentar sin duplicar la ficha.`
                  : message);
              } finally {
                setLinkCustomerSaving(false);
              }
            }} className="flex-1 bg-amber-400 font-black text-slate-950 hover:bg-amber-300 focus-visible:ring-2 focus-visible:ring-amber-700">{linkCustomerSaving ? 'Guardando…' : linkCustomerMode === 'new' ? 'Registrar ficha' : 'Asociar cliente'}</Button>
          </div>
        </DialogContent>
      </Dialog>
      <CustomerPickerDialog
        open={customerPickerOpen}
        customers={customers}
        initialSearch={customerPickerInitialSearch}
        onOpenChange={setCustomerPickerOpen}
        onSelect={selectCustomerFromPicker}
      />
    </div>
  );
}
