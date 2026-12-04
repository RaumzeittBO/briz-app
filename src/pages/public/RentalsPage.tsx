import { useState, useMemo, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Search, Bike, ChevronRight, ChevronLeft, ShoppingCart, ShoppingBag, Image as ImageIcon } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useStore } from '@/context/StoreContext';
import { useCart } from '@/context/CartContext';
import CustomerAuthModal from '@/components/layout/CustomerAuthModal';
import RentalCheckoutWizard from '@/components/rentals/RentalCheckoutWizard';
import type { RentalCartItem } from '@/components/rentals/RentalCheckoutWizard';
import { useLanguage } from '@/context/LanguageContext';
import { t, getLocalizedCategory, getLocalizedField, type Language } from '@/lib/translations';
import { businessWhatsAppUrl } from '@/lib/businessConfig';
import { CarouselArrows, useCarouselNavigation } from '@/components/common/CarouselArrows';

const RENTAL_CART_STORAGE_KEY = 'briz_rental_cart_v1';

import { exactIndividualRate, individualAccessoryDurations, usesIndividualDurationRates, type IndividualRentalRates } from '../../../functions/src/accessoryRentalRates';

type DisplayProduct = {
  id: string;
  name: string;
  nameEn?: string;
  description: string;
  descriptionEn?: string;
  details?: string;
  detailsEn?: string;
  imageUrl: string;
  additionalImageUrls?: string[];
  type: 'single' | 'combo';
  itemType?: 'bike' | 'accessory';
  individualRentalRates?: IndividualRentalRates;
  category?: string;
  secondaryCategories?: string[];
  hasWheelSizes: boolean;
  wheelSizes?: { size: string; stock: number }[];
  stock?: number;
  comboAvailability?: number;
  bottleneckReason?: string;
  components?: { name: string; qty: number; requiresWheelSize: boolean }[];
  pricePerHour: number; priceFrom5thHour: number; pricePerDay: number; pricePerWeek: number; pricePerMonth: number;
  price1Hour?: number; price2Hours?: number; price3Hours?: number; price4Hours?: number; price8Hours?: number; price24Hours?: number; price1Week?: number; price1Month?: number;
};

function productCategories(product: DisplayProduct) {
  const mainCategory = product.category || (product.itemType === 'accessory' ? 'Accesorios' : 'Otros');
  return [mainCategory, ...(product.secondaryCategories || [])];
}

function getRentalPriceTiers(product: DisplayProduct, lang: Language) {
  if (product.itemType === 'accessory' && usesIndividualDurationRates(product)) {
    return individualAccessoryDurations.flatMap(hours => {
      const value = exactIndividualRate(product, hours);
      return value === null ? [] : [{ label: `${hours} h`, value, accent: false }];
    });
  }
  const p1h = product.price1Hour || product.pricePerHour || 0;
  const p2h = product.price2Hours && product.price2Hours > 0 ? product.price2Hours : p1h * 2;
  const pDay = product.price24Hours || product.pricePerDay || 0;
  const pWeek = product.price1Week || product.pricePerWeek || 0;
  const pMonth = product.price1Month || product.pricePerMonth || 0;
  return [
    { label: lang === 'es' ? '1 Hora' : '1 Hour', value: p1h, accent: false },
    { label: lang === 'es' ? '2 Horas' : '2 Hours', value: p2h, accent: false },
    { label: lang === 'es' ? 'Día' : 'Day', value: pDay, accent: false },
    { label: lang === 'es' ? 'Semana' : 'Week', value: pWeek, accent: true },
    { label: lang === 'es' ? 'Mes' : 'Month', value: pMonth, accent: true },
  ].filter(tier => Number(tier.value) > 0);
}

const translateCategory = (cat: string, lang: Language, translations: Record<string, string>) => {
  return getLocalizedCategory(cat, translations, lang);
};

const translateProductName = (product: Pick<DisplayProduct, 'name' | 'nameEn'>, lang: Language) => {
  return getLocalizedField(product.name, product.nameEn, lang);
};

export default function RentalsPage() {
  const { language } = useLanguage();
  const { inventory, combos, getComboAvailability, getComboAvailabilityReport, currentCustomer, events, bikeCategories, categoryTranslations, publicBusinessConfig } = useStore();

  const sortCategories = (a: string, b: string) => {
    const indexA = bikeCategories.indexOf(a);
    const indexB = bikeCategories.indexOf(b);
    if (indexA !== -1 && indexB !== -1) return indexA - indexB;
    if (indexA !== -1) return -1;
    if (indexB !== -1) return 1;
    return a.localeCompare(b);
  };
  const { totalItems } = useCart();

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('Todas');
  const [expandedCategory, setExpandedCategory] = useState<string | null>(null);
  const [selected, setSelected] = useState<DisplayProduct | null>(null);

  const [searchParams] = useSearchParams();

  // Initialize and update selected category from URL search params
  useEffect(() => {
    const cat = searchParams.get('category');
    if (cat) {
      const decodedCat = decodeURIComponent(cat);
      setCategory(decodedCat);
      setExpandedCategory(decodedCat);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setCategory('Todas');
      setExpandedCategory(null);
    }
  }, [searchParams]);
  
  // Dynamic Scroll Container Refs & edge tracking
  const { setContainerRef, updateKeyState, scrollLeft, scrollRight, getEdges } =
    useCarouselNavigation(`${category}|${search}|${expandedCategory ?? ''}|${inventory.length}|${combos.length}`);

  const selectedEvent = useMemo(() => {
    const activeCat = expandedCategory || category;
    return (events || []).find(e => e.name === activeCat);
  }, [events, category, expandedCategory]);

  const getAvailableStock = (p: DisplayProduct): number => {
    if (p.type === 'combo') return p.comboAvailability ?? 0;
    if (p.hasWheelSizes && p.wheelSizes) {
      return p.wheelSizes.reduce((s, ws) => s + ws.stock, 0);
    }
    return p.stock ?? 0;
  };

  // Rental Cart state and wizard checkout steps (persisted across page reloads / language switches)
  const [rentalCart, setRentalCart] = useState<RentalCartItem[]>(() => {
    try {
      const saved = localStorage.getItem(RENTAL_CART_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [checkoutStep, setCheckoutStep] = useState<number>(1);
  const [authOpen, setAuthOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(RENTAL_CART_STORAGE_KEY, JSON.stringify(rentalCart));
    } catch {
      // ignore
    }
  }, [rentalCart]);

  // Build display list
  const products = useMemo((): DisplayProduct[] => {
    const items: DisplayProduct[] = [];

    // Single inventory items available for rental
    inventory.filter(i => i.active && i.availableForRental && (
      i.itemType !== 'accessory' || !usesIndividualDurationRates(i) ||
      individualAccessoryDurations.some(hours => exactIndividualRate(i, hours) !== null)
    )).forEach(i => {
      const durationRates = i.itemType === 'accessory' && usesIndividualDurationRates(i);
      items.push({
        id: i.id,
        name: i.name,
        nameEn: i.nameEn,
        description: i.description,
        descriptionEn: i.descriptionEn,
        details: i.details,
        detailsEn: i.detailsEn,
        imageUrl: i.imageUrl,
        additionalImageUrls: i.additionalImageUrls,
        type: 'single', itemType: i.itemType,
        individualRentalRates: i.individualRentalRates,
        category: i.category,
        hasWheelSizes: i.hasWheelSizes,
        wheelSizes: i.wheelSizes,
        stock: i.hasWheelSizes ? undefined : (i.stock ?? 0),
        pricePerHour: durationRates ? exactIndividualRate(i, 1) ?? 0 : i.pricePerHour,
        priceFrom5thHour: i.priceFrom5thHour,
        pricePerDay: i.pricePerDay, pricePerWeek: i.pricePerWeek, pricePerMonth: i.pricePerMonth,
        price1Hour: i.price1Hour, price2Hours: i.price2Hours, price3Hours: i.price3Hours,
        price4Hours: i.price4Hours, price8Hours: i.price8Hours, price24Hours: i.price24Hours,
        price1Week: i.price1Week, price1Month: i.price1Month,
      });
    });

    // Combos
    combos.filter(c => c.active && c.availableForRental).forEach(c => {
      const report = getComboAvailabilityReport(c.id);
      const avail = report.available;
      const comps = c.components.map(comp => {
        const item = inventory.find(i => i.id === comp.inventoryItemId);
        return { name: item?.name || comp.inventoryItemId, qty: comp.quantity, requiresWheelSize: comp.requiresWheelSize };
      });

      // Check if any component requires wheel size
      const hasWS = c.components.some(comp => {
        const item = inventory.find(i => i.id === comp.inventoryItemId);
        return item?.hasWheelSizes;
      });

      // Get wheel sizes from the bike component, adjusted by other components' stock
      let ws: { size: string; stock: number }[] | undefined;
      if (hasWS) {
        const bikeComp = c.components.find(comp => {
          const item = inventory.find(i => i.id === comp.inventoryItemId);
          return item?.hasWheelSizes;
        });

        if (bikeComp) {
          const bikeItem = inventory.find(i => i.id === bikeComp.inventoryItemId);
          
          // Calculate limiting stock from all OTHER components (non-bike)
          let othersMinAvail = Infinity;
          c.components.forEach(comp => {
            if (comp.inventoryItemId === bikeComp.inventoryItemId) return; // Skip the bike itself
            const item = inventory.find(i => i.id === comp.inventoryItemId);
            if (!item) return;
            const stock = item.hasWheelSizes ? 0 : (item.stock ?? 0); // Non-bike items usually don't have wheel sizes
            othersMinAvail = Math.min(othersMinAvail, Math.floor(stock / comp.quantity));
          });

          // Map wheel sizes and cap them by othersMinAvail
          ws = bikeItem?.wheelSizes?.map(w => ({
            size: w.size,
            stock: Math.min(Math.floor(w.stock / bikeComp.quantity), othersMinAvail)
          }));
        }
      }

      items.push({
        id: c.id,
        name: c.name,
        nameEn: c.nameEn,
        description: c.description,
        descriptionEn: c.descriptionEn,
        details: c.details,
        detailsEn: c.detailsEn,
        imageUrl: c.imageUrl,
        additionalImageUrls: c.additionalImageUrls,
        type: 'combo', hasWheelSizes: hasWS, wheelSizes: ws,
        category: c.category || 'Bicicletas',
        secondaryCategories: c.secondaryCategories,
        comboAvailability: avail,
        bottleneckReason: report.bottleneckReason,
        components: comps,
        pricePerHour: c.pricePerHour, priceFrom5thHour: c.priceFrom5thHour,
        pricePerDay: c.pricePerDay, pricePerWeek: c.pricePerWeek, pricePerMonth: c.pricePerMonth,
        price1Hour: c.price1Hour, price2Hours: c.price2Hours, price3Hours: c.price3Hours,
        price4Hours: c.price4Hours, price8Hours: c.price8Hours, price24Hours: c.price24Hours,
        price1Week: c.price1Week, price1Month: c.price1Month,
      });
    });

    return items;
  }, [inventory, combos, getComboAvailability, getComboAvailabilityReport]);

  const categories = useMemo(() => {
    const productCategorySet = new Set<string>();
    products.forEach(product => {
      productCategories(product).forEach(cat => productCategorySet.add(cat));
    });
    if ((events || []).length > 0) {
      productCategorySet.add('Eventos');
    }
    return ['Todas', ...Array.from(productCategorySet).sort(sortCategories)];
  }, [products, events, bikeCategories]);

  const matchesProductSearch = (p: DisplayProduct, query: string): boolean => {
    if (!query) return true;
    const q = query.toLowerCase();
    const enName = getLocalizedField(p.name, p.nameEn, 'en').toLowerCase();
    const enDesc = getLocalizedField(p.description, p.descriptionEn, 'en').toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      (p.details || '').toLowerCase().includes(q) ||
      enName.includes(q) ||
      enDesc.includes(q)
    );
  };

  const filtered = useMemo(() => {
    return products.filter(p => {
      if (category !== 'Todas') {
        if (!productCategories(p).includes(category)) return false;
      }
      return matchesProductSearch(p, search);
    });
  }, [products, category, search]);

  const openReservation = (p: DisplayProduct) => {
    setSelected(p);
    setCheckoutStep(1);
  };

  // Group products dynamically by their category field
  const productsByCategory = useMemo(() => {
    const groups: Record<string, DisplayProduct[]> = {};
    filtered.forEach(p => {
      const cats = category === 'Todas' ? productCategories(p) : [category];
      cats.forEach(groupName => {
        if (!groups[groupName]) {
          groups[groupName] = [];
        }
        groups[groupName].push(p);
      });
    });
    return groups;
  }, [filtered, category]);

  const categoriesToRender = useMemo(() => {
    return Object.keys(productsByCategory).sort(sortCategories);
  }, [productsByCategory]);

  const expandedProducts = useMemo(() => {
    if (!expandedCategory) return [];
    return products.filter(p => {
      if (!productCategories(p).includes(expandedCategory)) return false;
      return matchesProductSearch(p, search);
    });
  }, [products, expandedCategory, search]);

  const openCategoryView = (catName: string) => {
    setExpandedCategory(catName);
    setCategory(catName);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeCategoryView = () => {
    if (selectedEvent) {
      setExpandedCategory('Eventos');
      setCategory('Eventos');
    } else {
      setExpandedCategory(null);
      setCategory('Todas');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Render method for horizontal slider
  const renderCategorySlider = (
    title: string, 
    productsList: DisplayProduct[], 
    catKey: string
  ) => {
    if (productsList.length === 0) return null;

    const minPrice = Math.min(...productsList.map(p => p.pricePerHour).filter(price => price > 0));
    const displayMinPrice = minPrice !== Infinity ? minPrice : 0;

    return (
      <div className="relative py-10 border-b border-gray-100 last:border-b-0">
        {/* Category Header */}
        <div className="flex justify-between items-end mb-6">
          <div className="space-y-3 sm:space-y-1">
            <h2 
              className="font-tan text-[0.77rem] xs:text-[0.875rem] sm:text-[1.85rem] sm:leading-[1.22] lg:text-[2.2rem] uppercase tracking-normal text-brand-yellow [-webkit-text-stroke:1px_#000] drop-shadow-[1.2px_1.2px_0_rgba(0,0,0,1)] whitespace-nowrap sm:whitespace-normal"
            >
              <span translate="no">{translateCategory(title, language, categoryTranslations)}</span>
            </h2>
            <p className="text-[10px] sm:text-xs font-black uppercase text-gray-400 tracking-widest font-maiandra">
              {language === 'es' ? `Desde Bs. ${displayMinPrice} / Hora` : `From Bs. ${displayMinPrice} / Hour`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => openCategoryView(catKey)}
            className="font-maiandra text-xs sm:text-sm text-gray-500 hover:text-brand-yellow hover:underline transition-all tracking-wide underline"
          >
            {language === 'es' ? 'Ver todo' : 'View all'}
          </button>
        </div>

        {/* Horizontal Slider Area */}
        <div className="relative group/slider">
          <div 
            ref={setContainerRef(catKey)}
            onScroll={() => updateKeyState(catKey)}
            className="briz-horizontal-slider flex overflow-x-auto gap-6 pb-6 pt-2 snap-x snap-mandatory scroll-smooth px-1"
          >
            {productsList.map((p) => {
              const avail = getAvailableStock(p);
              const tiers = getRentalPriceTiers(p, language);
              return (
                <motion.div 
                  key={p.id}
                  className="min-w-[270px] sm:min-w-[320px] max-w-[320px] snap-start flex-shrink-0"
                  whileHover={avail > 0 ? { y: -6 } : undefined}
                  transition={{ duration: 0.3 }}
                >
                  <Card 
                    className={`bg-white border border-gray-100/80 rounded-[1.8rem] shadow-sm transition-all duration-300 h-full flex flex-col overflow-hidden ${avail > 0 ? 'cursor-pointer hover:shadow-xl' : 'cursor-not-allowed opacity-75'}`}
                    onClick={() => {
                      if (avail > 0) openReservation(p);
                    }}
                  >
                    {/* Image Container - Rounded, full size, no overlay box covering the bike */}
                    <div className="relative aspect-[4/3] bg-white overflow-hidden rounded-t-[1.8rem] flex items-center justify-center">
                      {p.imageUrl ? (
                        <img 
                          src={p.imageUrl} 
                          alt={translateProductName(p, language)} 
                          className="w-full h-full object-contain p-4" 
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Bike className="w-12 h-12 text-brand-yellow/30" />
                        </div>
                      )}
                      
                      {/* Availability badge */}
                      {avail <= 0 ? (
                        <Badge
                          title={p.bottleneckReason || 'Agotado'}
                          className="absolute top-4 right-4 bg-brand-charcoal text-white text-[9px] font-black uppercase border-0 max-w-[180px] truncate"
                        >
                          {p.type === 'combo' && p.bottleneckReason && p.bottleneckReason !== 'Disponible'
                            ? p.bottleneckReason
                            : (language === 'es' ? 'Agotado' : 'Out of stock')}
                        </Badge>
                      ) : (
                        <Badge className="absolute top-4 right-4 text-[9px] font-black uppercase px-2 py-1 border-0 bg-brand-yellow text-brand-black">
                          {p.type === 'combo'
                            ? 'Combo'
                            : p.itemType === 'bike'
                              ? (language === 'es' ? 'Bicicleta' : 'Bicycle')
                              : (language === 'es' ? 'Accesorio' : 'Accessory')}
                        </Badge>
                      )}
                    </div>

                    <CardContent className="p-5 flex-1 flex flex-col justify-between bg-white">
                      <div>
                        {/* Title of bike in TAN Tangkiwood */}
                        <h3 className="font-tangkiwood text-lg sm:text-xl text-brand-black leading-tight truncate">
                          <span translate="no">{translateProductName(p, language)}</span>
                        </h3>
                        <p className="text-xs font-sans text-gray-400 mt-1 line-clamp-2 leading-relaxed">
                          {getLocalizedField(p.description, p.descriptionEn, language) || t('Disponible para alquiler', language)}
                        </p>
                      </div>

                      {/* Pricing breakdown */}
                      <div className="pt-4 border-t border-gray-50 mt-4">
                        <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
                          {tiers.map(tier => (
                            <div key={tier.label} className="min-w-0">
                              <span className={`block font-black leading-none text-base sm:text-lg ${tier.accent ? 'text-red-600' : 'text-brand-black'}`}>
                                Bs. {tier.value}
                              </span>
                              <span className={`block font-maiandra text-[9px] font-black uppercase leading-none ${tier.accent ? 'text-red-300' : 'text-gray-300'}`}>
                                / {tier.label}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </motion.div>
              );
            })}
          </div>

          {/* Navigation left & right arrows */}
          <CarouselArrows
            canScrollLeft={getEdges(catKey).canScrollLeft}
            canScrollRight={getEdges(catKey).canScrollRight}
            onScrollLeft={() => scrollLeft(catKey)}
            onScrollRight={() => scrollRight(catKey)}
            language={language}
          />
        </div>
      </div>
    );
  };

  // Show the Special Events overview ONLY when viewing 'Todas' (with no active search/expanded category) OR when 'Eventos' is explicitly selected
  const shouldShowEventsOverview =
    !selectedEvent &&
    !expandedCategory &&
    (events || []).length > 0 &&
    category === 'Todas' &&
    !search.trim();

  return (
    <div className="pt-[64px] lg:pt-[86px] bg-[#FFFDF3] min-h-screen">
      {selected ? (
        <div className="max-w-3xl mx-auto px-4 py-10">
          <RentalCheckoutWizard 
            selectedProduct={selected}
            setSelectedProduct={setSelected}
            cart={rentalCart}
            setCart={setRentalCart}
            step={checkoutStep}
            setStep={setCheckoutStep}
            onClose={() => setSelected(null)}
            setAuthOpen={setAuthOpen}
          />
          
          {/* Auth Modal Trigger */}
          <CustomerAuthModal 
            isOpen={authOpen} 
            onClose={() => setAuthOpen(false)} 
            onSuccess={() => setCheckoutStep(4)}
          />
        </div>
      ) : (
        <>
      {/* Welcome Banner for logged-in customers */}
      {currentCustomer && (
        <div className="w-full bg-brand-yellow/10 border-b border-brand-yellow/20 py-3 px-4">
          <p className="text-center text-sm font-black text-brand-black font-maiandra tracking-wide">
            {language === 'es' ? (
              <>¡Gracias <span className="uppercase">{currentCustomer.name.split(' ')[0]}</span>! Bienvenid@ nuevamente 💛🚲</>
            ) : (
              <>Thank you, <span className="uppercase">{currentCustomer.name.split(' ')[0]}</span>! Welcome back 💛🚲</>
            )}
          </p>
        </div>
      )}

      {/* Filters & Search Row */}
      <div className="sticky top-[64px] lg:top-[86px] z-40 bg-background/90 backdrop-blur-md border-b border-gray-100/50 py-5 overflow-hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 w-full">
          <div className="flex flex-col md:flex-row md:flex-nowrap items-stretch md:items-center gap-4 min-w-0">
            {/* Search Input Card */}
            <div className="w-full md:w-[320px] lg:w-[360px] shrink-0 relative">
              <div className="flex items-center bg-white border-2 border-brand-yellow rounded-full px-4 py-1.5 shadow-sm focus-within:ring-2 focus-within:ring-brand-yellow/30 transition-all">
                <Input 
                  type="text" 
                  placeholder={language === 'es' ? 'Buscar en Briz...' : 'Search in Briz...'} 
                  value={search} 
                  onChange={e => setSearch(e.target.value)}
                  className="border-0 bg-transparent h-10 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 placeholder:text-gray-400 font-sans font-medium text-base text-brand-black w-full"
                />
                <button className="bg-brand-yellow hover:bg-brand-yellow-light text-brand-black p-2.5 rounded-full flex items-center justify-center transition-colors">
                  <Search className="w-4 h-4" strokeWidth={2.5} />
                </button>
              </div>
            </div>
            
            {/* Category filters & Cart */}
            <div className="flex items-center gap-3 w-full md:flex-1 md:min-w-0">
              <div className="briz-horizontal-slider flex flex-1 min-w-0 gap-2 overflow-x-auto overflow-y-hidden py-1 px-1 scroll-smooth">
                {categories.map(c => (
                  <Button 
                    key={c} 
                    variant={category === c ? 'default' : 'outline'} 
                    size="sm"
                    className={`shrink-0 whitespace-nowrap rounded-full px-6 h-10 font-sans font-bold text-sm tracking-wide transition-all ${
                      category === c 
                        ? 'bg-brand-yellow text-brand-black border-brand-yellow shadow-md scale-105' 
                        : 'bg-white text-gray-500 border-gray-200 hover:border-brand-yellow hover:text-brand-black'
                    }`}
                    onClick={() => {
                      if (c === 'Todas') {
                        setExpandedCategory(null);
                        setCategory('Todas');
                      } else if (c === 'Eventos') {
                        setExpandedCategory('Eventos');
                        setCategory('Eventos');
                      } else {
                        setExpandedCategory(null);
                        setCategory(c);
                      }
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                  >
                    <span translate="no">{translateCategory(c, language, categoryTranslations)}</span>
                  </Button>
                ))}
              </div>

              <Link to="/shop" className="shrink-0">
                <Button 
                  variant="outline" 
                  className="relative rounded-full h-10 w-10 p-0 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black border-0 shadow-md hover:scale-105 transition-transform flex items-center justify-center"
                >
                  <ShoppingCart className="w-5 h-5" strokeWidth={2.2} />
                  {totalItems > 0 && (
                    <Badge className="absolute -top-1 -right-1 bg-brand-black text-brand-yellow font-black text-[10px] min-w-4 h-4 flex items-center justify-center p-0 rounded-full shadow-sm">
                      {totalItems}
                    </Badge>
                  )}
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* Products Category Sliders or Event View */}
      <section className="py-10 min-h-[50vh] bg-background">
        <div className="max-w-7xl mx-auto px-4">

          {/* ── SPECIAL EVENTS SECTION (ONLY shown when category === 'Todas' and not filtering/expanded) ── */}
          {shouldShowEventsOverview && (
            <div className="mb-12 pb-10 border-b border-gray-100">
              <div className="flex items-end justify-between mb-6">
                <div className="space-y-1">
                  <h2 className="font-tan text-[0.77rem] xs:text-[0.875rem] sm:text-[1.85rem] sm:leading-[1.22] lg:text-[2.2rem] uppercase tracking-normal text-brand-yellow [-webkit-text-stroke:1px_#000] drop-shadow-[1.2px_1.2px_0_rgba(0,0,0,1)]">
                    {language === 'es' ? 'Eventos Especiales' : 'Special Events'}
                  </h2>
                  <p className="text-[10px] sm:text-xs font-black uppercase text-gray-400 tracking-widest font-maiandra">
                    {language === 'es'
                      ? 'Paquetes para cumpleaños, bodas y eventos corporativos'
                      : 'Packages for birthdays, weddings, and corporate events'}
                  </p>
                </div>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {(events || []).map(ev => {
                  const firstImg = ev.subcategories?.[0]?.images?.[0] || ev.images?.[0] || '';
                  const evName = getLocalizedField(ev.name, ev.nameEn, language);
                  const evDesc = getLocalizedField(ev.description, ev.descriptionEn, language);
                  return (
                    <motion.div
                      key={ev.id}
                      whileHover={{ y: -5 }}
                      transition={{ duration: 0.25 }}
                      onClick={() => openCategoryView(ev.name)}
                      className="cursor-pointer group rounded-[1.8rem] overflow-hidden bg-white border border-gray-100 shadow-sm hover:shadow-xl transition-all duration-300"
                    >
                      <div className="relative aspect-[16/9] bg-gray-50 overflow-hidden">
                        {firstImg ? (
                          <img src={firstImg} alt={evName} className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <ImageIcon className="w-10 h-10 text-gray-200" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                        <div className="absolute bottom-4 left-4 right-4">
                          <h3 className="font-tan text-white text-xl uppercase drop-shadow-md leading-tight">{evName}</h3>
                          {ev.price !== undefined && (
                            <span className="inline-block mt-1 bg-brand-yellow text-brand-black text-[10px] font-black px-2 py-0.5 rounded-md uppercase">
                              {language === 'es' ? `Desde Bs. ${ev.price}` : `From Bs. ${ev.price}`}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="p-5 flex items-center justify-between">
                        <p className="text-xs text-gray-500 font-medium line-clamp-2 flex-1 pr-4">{evDesc}</p>
                        <span className="shrink-0 bg-brand-yellow text-brand-black text-[10px] font-black px-3 py-2 rounded-full uppercase tracking-wide group-hover:bg-brand-black group-hover:text-brand-yellow transition-colors">
                          {language === 'es' ? 'Ver fotos →' : 'View photos →'}
                        </span>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            </div>
          )}

          {selectedEvent ? (
            <EventSpecialView event={selectedEvent} onClose={closeCategoryView} language={language} businessPhone={publicBusinessConfig.whatsapp} businessName={publicBusinessConfig.businessName} />
          ) : (expandedCategory === 'Eventos' || category === 'Eventos') ? (
            <div className="py-8">
              <div className="mb-7 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <button
                    type="button"
                    onClick={closeCategoryView}
                    className="mb-3 inline-flex rounded-full border border-brand-yellow/40 bg-white px-4 py-2 text-xs font-black text-brand-black shadow-sm hover:bg-brand-yellow"
                  >
                    {language === 'es' ? '← Volver a categorías' : '← Back to categories'}
                  </button>
                  <h1 
                    className="font-tan text-[1.5rem] xs:text-[1.8rem] sm:text-[2.2rem] sm:leading-[1.18] lg:text-[2.6rem] uppercase tracking-normal text-brand-yellow [-webkit-text-stroke:1.1px_#000] drop-shadow-[1.5px_1.5px_0_rgba(0,0,0,1)] whitespace-normal break-words"
                  >
                    {language === 'es' ? 'Eventos Especiales' : 'Special Events'}
                  </h1>
                  <p className="mt-3.5 sm:mt-2 text-[10px] sm:text-xs font-black uppercase text-gray-400 tracking-widest font-maiandra">
                    {(events || []).length}{' '}
                    {language === 'es'
                      ? ((events || []).length === 1 ? 'evento disponible' : 'eventos disponibles')
                      : ((events || []).length === 1 ? 'event available' : 'events available')}
                  </p>
                </div>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {(events || []).map(ev => {
                  const firstImg = ev.subcategories?.[0]?.images?.[0] || ev.images?.[0] || '';
                  const evName = getLocalizedField(ev.name, ev.nameEn, language);
                  const evDesc = getLocalizedField(ev.description, ev.descriptionEn, language);
                  return (
                    <motion.div
                      key={ev.id}
                      whileHover={{ y: -5 }}
                      transition={{ duration: 0.25 }}
                      onClick={() => openCategoryView(ev.name)}
                      className="cursor-pointer group rounded-[1.8rem] overflow-hidden bg-white border border-gray-100 shadow-sm hover:shadow-xl transition-all duration-300"
                    >
                      <div className="relative aspect-[16/9] bg-gray-50 overflow-hidden">
                        {firstImg ? (
                          <img src={firstImg} alt={evName} className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <ImageIcon className="w-10 h-10 text-gray-200" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                        <div className="absolute bottom-4 left-4 right-4">
                          <h3 className="font-tan text-white text-xl uppercase drop-shadow-md leading-tight">{evName}</h3>
                          {ev.price !== undefined && (
                            <span className="inline-block mt-1 bg-brand-yellow text-brand-black text-[10px] font-black px-2 py-0.5 rounded-md uppercase">
                              {language === 'es' ? `Desde Bs. ${ev.price}` : `From Bs. ${ev.price}`}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="p-5 flex items-center justify-between">
                        <p className="text-xs text-gray-500 font-medium line-clamp-2 flex-1 pr-4">{evDesc}</p>
                        <span className="shrink-0 bg-brand-yellow text-brand-black text-[10px] font-black px-3 py-2 rounded-full uppercase tracking-wide group-hover:bg-brand-black group-hover:text-brand-yellow transition-colors">
                          {language === 'es' ? 'Ver fotos →' : 'View photos →'}
                        </span>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            </div>
          ) : expandedCategory ? (
            <div className="py-8">
              <div className="mb-7 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <button
                    type="button"
                    onClick={closeCategoryView}
                    className="mb-3 inline-flex rounded-full border border-brand-yellow/40 bg-white px-4 py-2 text-xs font-black text-brand-black shadow-sm hover:bg-brand-yellow"
                  >
                    {language === 'es' ? '← Volver a categorías' : '← Back to categories'}
                  </button>
                  <h1 
                    className="font-tan text-[1.5rem] xs:text-[1.8rem] sm:text-[2.2rem] sm:leading-[1.18] lg:text-[2.6rem] uppercase tracking-normal text-brand-yellow [-webkit-text-stroke:1.1px_#000] drop-shadow-[1.5px_1.5px_0_rgba(0,0,0,1)] whitespace-normal break-words"
                  >
                    <span translate="no">{translateCategory(expandedCategory, language, categoryTranslations)}</span>
                  </h1>
                  <p className="mt-3.5 sm:mt-2 text-[10px] sm:text-xs font-black uppercase text-gray-400 tracking-widest font-maiandra">
                    {expandedProducts.length}{' '}
                    {language === 'es'
                      ? (expandedProducts.length === 1 ? 'producto disponible' : 'productos disponibles')
                      : (expandedProducts.length === 1 ? 'product available' : 'products available')}
                  </p>
                </div>
              </div>
              {expandedProducts.length === 0 ? (
                <div className="rounded-3xl bg-white p-10 text-center text-gray-400 font-medium font-sans shadow-sm">
                  {language === 'es' ? 'No hay productos en esta categoría.' : 'No products in this category.'}
                </div>
              ) : (
                <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {expandedProducts.map(p => {
                    const avail = getAvailableStock(p);
                    return (
                      <Card
                        key={p.id}
                        className={`bg-white border border-gray-100/80 rounded-[1.8rem] shadow-sm transition-all duration-300 h-full flex flex-col overflow-hidden ${avail > 0 ? 'cursor-pointer hover:shadow-xl hover:-translate-y-1' : 'cursor-not-allowed opacity-75'}`}
                        onClick={() => {
                          if (avail > 0) openReservation(p);
                        }}
                      >
                        <div className="relative aspect-[4/3] bg-white overflow-hidden rounded-t-[1.8rem] flex items-center justify-center">
                          {p.imageUrl ? <img src={p.imageUrl} alt={translateProductName(p, language)} className="w-full h-full object-contain p-4" /> : <Bike className="w-12 h-12 text-brand-yellow/30" />}
                          <Badge className={`absolute top-4 right-4 text-[9px] font-black uppercase px-2 py-1 border-0 max-w-[180px] truncate ${avail <= 0 ? 'bg-brand-charcoal text-white' : 'bg-brand-yellow text-brand-black'}`}>
                            {avail <= 0
                              ? (p.type === 'combo' && p.bottleneckReason && p.bottleneckReason !== 'Disponible'
                                  ? p.bottleneckReason
                                  : (language === 'es' ? 'Agotado' : 'Out of stock'))
                              : p.type === 'combo'
                                ? 'Combo'
                                : p.itemType === 'bike'
                                  ? (language === 'es' ? 'Bicicleta' : 'Bicycle')
                                  : (language === 'es' ? 'Accesorio' : 'Accessory')}
                          </Badge>
                        </div>
                        <CardContent className="p-5 flex-1 flex flex-col justify-between bg-white">
                          <div>
                            <h3 className="font-tangkiwood text-lg sm:text-xl text-brand-black leading-tight">
                              <span translate="no">{translateProductName(p, language)}</span>
                            </h3>
                            <p className="text-xs font-sans text-gray-400 mt-1 line-clamp-2 leading-relaxed">
                              {getLocalizedField(p.description, p.descriptionEn, language) || t('Disponible para alquiler', language)}
                            </p>
                          </div>
                          <div className="pt-4 border-t border-gray-50 mt-4">
                            <span className="block font-maiandra text-[9px] text-gray-400 uppercase tracking-widest leading-none mb-1">
                              {language === 'es' ? 'Desde' : 'From'}
                            </span>
                            <span className="font-tan text-xl text-brand-black leading-none">Bs. {p.pricePerHour}</span>
                            <span className="font-maiandra text-[10px] text-gray-500 font-bold ml-1">
                              / {language === 'es' ? 'Hora' : 'Hour'}
                            </span>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-20 text-gray-400 font-medium font-sans">
              {language === 'es' ? 'No hay productos disponibles para alquiler.' : 'No rental products found.'}
            </div>
          ) : (
              categoriesToRender.map(catName => (
                <div key={catName}>
                  {renderCategorySlider(catName, productsByCategory[catName], catName)}
                </div>
              ))
          )}
        </div>
      </section>

        </>
      )}

      {/* Floating Rental Cart Indicator */}
      {!selected && rentalCart.length > 0 && (
        <motion.button 
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          onClick={() => {
            setSelected(rentalCart[0].product);
            setCheckoutStep(2);
          }}
          className="fixed bottom-6 right-6 z-50 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black w-16 h-16 rounded-full flex items-center justify-center shadow-2xl hover:scale-105 transition-all cursor-pointer group"
          title={language === 'es' ? 'Ver Carrito de Alquiler' : 'View Rental Cart'}
        >
          <div className="relative">
            <ShoppingBag className="w-7 h-7" strokeWidth={2.2} />
            <Badge className="absolute -top-2.5 -right-2.5 bg-brand-black text-brand-yellow font-black text-[10px] min-w-5 h-5 flex items-center justify-center p-0 rounded-full border border-brand-yellow/20">
              {rentalCart.reduce((sum, item) => sum + item.quantity, 0)}
            </Badge>
          </div>
        </motion.button>
      )}
    </div>
  );
}

function EventSpecialView({ event, onClose, language, businessPhone, businessName }: { event: any; onClose: () => void; language: Language; businessPhone: string; businessName: string }) {
    const [activeSubIndex, setActiveSubIndex] = useState(0);
    const [activeIndex, setActiveIndex] = useState(0);

    const subcategories = event.subcategories || [];
    const hasSubcategories = subcategories.length > 0;

    const currentImages = hasSubcategories
        ? (subcategories[activeSubIndex]?.images || [])
        : (event.images || []);

    // Reset carousel image index when subcategory changes
    useEffect(() => {
        setActiveIndex(0);
    }, [activeSubIndex]);

    const handlePrev = () => {
        if (currentImages.length === 0) return;
        setActiveIndex((prev) => (prev === 0 ? currentImages.length - 1 : prev - 1));
    };

    const handleNext = () => {
        if (currentImages.length === 0) return;
        setActiveIndex((prev) => (prev === currentImages.length - 1 ? 0 : prev + 1));
    };

    const eventName = getLocalizedField(event.name, event.nameEn, language);
    const eventDesc = getLocalizedField(event.description, event.descriptionEn, language);
    const activeSubcategoryName = hasSubcategories
        ? getLocalizedField(subcategories[activeSubIndex]?.name, event.subcategoryNamesEn?.[activeSubIndex], language)
        : (language === 'es' ? 'General' : 'General');

    const waLink = businessWhatsAppUrl(businessPhone, language === 'es'
        ? `Hola ${businessName}, deseo consultar sobre el evento especial de alquiler: ${event.name} (Subcategoría: ${activeSubcategoryName})`
        : `Hello ${businessName}, I want to inquire about the special rental event: ${eventName} (Subcategory: ${activeSubcategoryName})`);

    return (
        <div className="py-6">
            <button
                type="button"
                onClick={onClose}
                className="mb-8 inline-flex rounded-full border border-brand-yellow/40 bg-white px-5 py-2 text-xs font-black text-brand-black shadow-sm hover:bg-brand-yellow transition-all cursor-pointer"
            >
                {language === 'es' ? '← Volver a categorías' : '← Back to categories'}
            </button>

            {/* Subcategory selection tabs - Horizontal scrollable container for mobile */}
            {hasSubcategories && (
                <div className="w-full flex overflow-x-auto gap-2 mb-8 bg-white border border-gray-100/85 rounded-2xl sm:rounded-[1.8rem] p-2.5 shadow-sm no-scrollbar">
                    {subcategories.map((sub: any, idx: number) => {
                        const isSelected = activeSubIndex === idx;
                        return (
                            <button
                                key={idx}
                                onClick={() => setActiveSubIndex(idx)}
                                className={`px-4 py-2.5 sm:px-5 sm:py-3 rounded-xl text-[10px] sm:text-xs font-black uppercase tracking-wider transition-all cursor-pointer shrink-0 whitespace-nowrap ${
                                    isSelected 
                                        ? 'bg-brand-yellow text-brand-black shadow-sm scale-102' 
                                        : 'bg-gray-50 text-gray-500 hover:bg-gray-100 hover:text-brand-black'
                                }`}
                            >
                                {getLocalizedField(sub.name, event.subcategoryNamesEn?.[idx], language)}
                            </button>
                        );
                    })}
                </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 bg-white rounded-3xl lg:rounded-[2.5rem] border border-gray-100 p-4 sm:p-10 shadow-lg overflow-hidden w-full max-w-full">
                {/* Left Side: Photo Carousel */}
                <div className="lg:col-span-7 flex flex-col gap-4 w-full min-w-0">
                    {/* Main Active Image Display */}
                    <div className="relative w-full h-[280px] xs:h-[350px] sm:h-[450px] md:h-[500px] bg-gray-50 rounded-2xl overflow-hidden group border border-gray-100">
                        {currentImages.length > 0 ? (
                            <>
                                <div className="absolute inset-0 flex items-center justify-center p-2 z-0">
                                    <AnimatePresence mode="wait">
                                        <motion.img
                                            key={`${activeSubIndex}-${activeIndex}`}
                                            src={currentImages[activeIndex]}
                                            initial={{ opacity: 0 }}
                                            animate={{ opacity: 1 }}
                                            exit={{ opacity: 0 }}
                                            transition={{ duration: 0.3 }}
                                            className="max-w-full max-h-full object-contain pointer-events-none"
                                        />
                                    </AnimatePresence>
                                </div>

                                {/* Navigation Arrows */}
                                {currentImages.length > 1 && (
                                    <>
                                        <button
                                            onClick={handlePrev}
                                            className="absolute left-3 top-1/2 -translate-y-1/2 bg-black/60 hover:bg-black text-white p-2 sm:p-2.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer z-10"
                                        >
                                            <ChevronLeft className="w-4 h-4" />
                                        </button>
                                        <button
                                            onClick={handleNext}
                                            className="absolute right-3 top-1/2 -translate-y-1/2 bg-black/60 hover:bg-black text-white p-2 sm:p-2.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer z-10"
                                        >
                                            <ChevronRight className="w-4 h-4" />
                                        </button>
                                    </>
                                )}
                            </>
                        ) : (
                            <div className="flex flex-col items-center justify-center gap-2 text-gray-300">
                                <ImageIcon className="w-12 h-12" />
                                <span className="text-xs font-bold">
                                    {language === 'es' ? 'No hay fotos disponibles' : 'No photos available'}
                                </span>
                            </div>
                        )}
                    </div>

                    {/* Thumbnails Row */}
                    {currentImages.length > 1 && (
                        <div className="w-full flex gap-2 overflow-x-auto py-1 scroll-smooth no-scrollbar">
                            {currentImages.map((img: string, idx: number) => (
                                <button
                                    key={idx}
                                    onClick={() => setActiveIndex(idx)}
                                    className={`relative aspect-[4/3] w-16 sm:w-24 rounded-lg overflow-hidden border-2 shrink-0 transition-all cursor-pointer ${
                                        activeIndex === idx ? 'border-brand-yellow scale-102 shadow-md' : 'border-transparent hover:border-gray-200'
                                    }`}
                                >
                                    <img src={img} className="w-full h-full object-cover" />
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                {/* Right Side: Details & CTA */}
                <div className="lg:col-span-5 flex flex-col justify-between gap-6 py-2 w-full min-w-0">
                    <div className="space-y-4">
                        <span className="inline-block px-3 py-1 rounded-md bg-brand-yellow/10 text-brand-yellow-vibrant text-[10px] font-black uppercase tracking-wider">
                            {language === 'es' ? 'Paquete Especial Alquiler' : 'Special Rental Package'}
                        </span>
                        <h2 className="font-tan text-2xl sm:text-4xl uppercase leading-tight text-brand-charcoal tracking-wide break-words whitespace-normal">
                            {eventName}
                        </h2>
                        
                        {event.price !== undefined && (
                            <div className="pt-2">
                                <span className="block text-[10px] font-black text-gray-400 uppercase tracking-widest leading-none mb-1">
                                    {language === 'es' ? 'Precio estimado' : 'Estimated Price'}
                                </span>
                                <span className="font-tan text-2xl sm:text-3xl text-brand-black">Bs. {event.price}</span>
                            </div>
                        )}

                        <div className="pt-4 border-t border-gray-100">
                            <h4 className="text-xs font-black uppercase tracking-widest text-brand-charcoal/60 mb-2">
                                {language === 'es' ? 'Detalles del Evento' : 'Event Details'}
                            </h4>
                            <p className="text-gray-600 text-sm sm:text-base font-medium leading-relaxed whitespace-pre-line break-words">
                                {eventDesc}
                            </p>
                        </div>
                    </div>

                    <a href={waLink} target="_blank" rel="noopener noreferrer" className="block w-full pt-4">
                        <Button className="w-full min-h-14 h-auto py-3 px-4 bg-brand-yellow hover:bg-brand-yellow-light text-brand-black font-black uppercase tracking-wider rounded-xl shadow-lg transition-transform hover:scale-[1.01] text-xs sm:text-sm cursor-pointer flex items-center justify-center text-center leading-tight whitespace-normal">
                            {language === 'es' ? 'Reservar / Cotizar por WhatsApp' : 'Book / Inquire via WhatsApp'}
                        </Button>
                    </a>
                </div>
            </div>
        </div>
    );
}
