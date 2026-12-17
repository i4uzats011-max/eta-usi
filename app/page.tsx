'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { fetchGraphQL } from '@/lib/graphql';
import { formatGlobalDate } from '@/lib/dateUtils';
import { translateToEnglish } from '@/lib/translate';
import { getSavedMobileSession } from '@/lib/mobileBridge';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import {
  Package,
  Truck,
  Search,
  Calendar,
  Layers,
  MapPin,
  Clock,
  ShieldCheck,
  AlertCircle,
  FileText,
  Weight,
  Box,
  Phone,
  Mail,
  HelpCircle,
  Ship,
  Plane,
  Globe,
  CheckCircle2,
  Anchor,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Star,
  Users,
  Award,
  ArrowRight,
  TrendingUp,
  Compass,
  Printer,
  Download,
  Warehouse,
  Boxes,
  ExternalLink,
  Calculator,
  Send,
  Navigation,
  Check,
  Filter,
  DollarSign,
  Info,
  CalendarDays,
  FileCheck2,
} from 'lucide-react';
import { getCarrierTrackingUrl, getLdbRailwayTrackingUrl } from '@/lib/trackingUrls';
import PublicCargoChatBot from '@/components/PublicCargoChatBot';

function formatCBM(volume: any): string {
  if (volume === null || volume === undefined || volume === '' || volume === 'N/A') {
    return 'N/A';
  }
  const clean = String(volume).replace(/cbm|m3/gi, '').trim();
  const num = parseFloat(clean);
  if (!isNaN(num)) {
    if (clean.includes('.')) {
      return `${clean} CBM`;
    }
    return `${num.toFixed(2)} CBM`;
  }
  return `${volume} CBM`;
}

export default function PublicTrackerPage() {
  const router = useRouter();

  // Auto-redirect to logged-in workspace on mobile app startup
  useEffect(() => {
    getSavedMobileSession().then((sess) => {
      if (sess && sess.token && sess.role) {
        if (sess.role === 'sales_head' || sess.role === 'sales_person') {
          router.replace('/sales');
        } else if (sess.role === 'operations_head') {
          router.replace('/operations');
        } else if (sess.role === 'clearance_user') {
          router.replace('/clearance');
        } else if (sess.role === 'accountant') {
          router.replace('/accounting');
        } else if (sess.role === 'dispatcher') {
          router.replace('/dispatcher');
        } else if (sess.role === 'biller') {
          router.replace('/biller');
        } else if (sess.role === 'developer') {
          router.replace('/admin/visitors');
        } else if (sess.role === 'staff') {
          router.replace('/admin/view');
        } else if (sess.role === 'admin') {
          router.replace('/admin');
        }
      }
    });
  }, [router]);

  // Top-Level Hero eBusiness Tab (Modeled after MSC.com: Track a shipment | Instant quote | Book a shipment)
  const [heroWidgetTab, setHeroWidgetTab] = useState<'track' | 'quote' | 'book'>('track');

  // Tracking sub-tab: 'receipt' (Bill No) vs 'container' (Container No)
  const [activeTab, setActiveTab] = useState<'receipt' | 'container'>('receipt');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Carton verification state for duplicate receipts across warehouses
  const [pendingCartonReceipt, setPendingCartonReceipt] = useState<string | null>(null);
  const [cartonInput, setCartonInput] = useState('');
  const [cartonVerificationError, setCartonVerificationError] = useState<string | null>(null);

  // Instant Freight Quote States
  const [quoteContainerType, setQuoteContainerType] = useState<'20GP' | '40HQ' | 'LCL'>('40HQ');
  const [quoteOrigin, setQuoteOrigin] = useState('Ningbo (CNNGB)');
  const [quoteDestination, setQuoteDestination] = useState('Nhava Sheva / JNPT (INNSA)');
  const [quoteCbm, setQuoteCbm] = useState('10');
  const [quoteWeight, setQuoteWeight] = useState('3500');
  const [quoteItemName, setQuoteItemName] = useState('');
  const [quoteItemWeightKg, setQuoteItemWeightKg] = useState('');
  const [quoteItemVolumeCbm, setQuoteItemVolumeCbm] = useState('');
  const [quoteItemPieces, setQuoteItemPieces] = useState('');
  const [itemEstimateLoading, setItemEstimateLoading] = useState(false);
  const [itemEstimateResult, setItemEstimateResult] = useState<any | null>(null);
  const [itemEstimateError, setItemEstimateError] = useState<string | null>(null);

  const handleEstimatePublicItemRate = async (overrideItem?: string, includePacking = true) => {
    const q = (overrideItem ?? quoteItemName).trim();
    if (!q || q.length < 2) return;
    if (overrideItem) setQuoteItemName(overrideItem);
    setItemEstimateLoading(true);
    setItemEstimateError(null);
    try {
      const res = await fetch('/api/public/rate-estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemName: q,
          weightKg: includePacking ? quoteItemWeightKg.trim() || undefined : undefined,
          volumeCbm: includePacking ? quoteItemVolumeCbm.trim() || undefined : undefined,
          pieceCount: includePacking ? quoteItemPieces.trim() || undefined : undefined,
          origin: quoteOrigin,
          destination: quoteDestination,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.blockedByPolicy) {
        setItemEstimateResult(null);
        setItemEstimateError(data.message || data.error || 'Unable to fetch estimate');
        return;
      }
      setItemEstimateResult(data.estimate || null);
    } catch (e: any) {
      setItemEstimateError(e?.message || 'Unable to compute estimated rate');
    } finally {
      setItemEstimateLoading(false);
    }
  };

  // Quick Booking Form States
  const [bookingForm, setBookingForm] = useState({
    company: '',
    origin: 'Ningbo Warehouse',
    destination: 'Delhi NCR (ICD Tughlakabad)',
    commodity: '',
    cartons: '',
    contact: '',
  });
  const [bookingSubmitted, setBookingSubmitted] = useState(false);
  const [bookingRef, setBookingRef] = useState('');

  // Download & Print Sanitized PDF Receipt (ZERO carrier details exposed)
  const downloadReceiptPDF = (receiptNumber: string, shipments: any[]) => {
    if (!shipments || shipments.length === 0) return;
    try {
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const primary = shipments[0];

      // Navy Blue Header Banner
      doc.setFillColor(11, 25, 44);
      doc.rect(0, 0, 210, 32, 'F');

      // Title & Company Contact Info
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(14);
      doc.setFont('helvetica', 'bold');
      doc.text('US INTERNATIONAL LOGISTICS', 14, 13);

      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.text('China to India Freight & Cargo Forwarding Solutions', 14, 19);
      doc.text('Phone: +91 9355456060   |   Email: info@usinternationallogistics.com   |   Delhi, India', 14, 25);

      // Amber Gold Accent Divider (MSC Maritime Style)
      doc.setFillColor(245, 158, 11);
      doc.rect(0, 32, 210, 2, 'F');

      // Document Header
      doc.setTextColor(15, 23, 42);
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.text('CARGO RECEIPT & DELIVERY CONFIRMATION SLIP', 14, 43);

      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);
      doc.text(`Generated: ${new Date().toLocaleString()}   |   Total Cargo Items: ${shipments.length}`, 14, 49);

      // Summary Overview Box
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, 53, 182, 42, 3, 3, 'FD');

      doc.setTextColor(15, 23, 42);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'bold');
      doc.text('Receipt Number:', 18, 61);
      doc.setFont('helvetica', 'normal');
      doc.text(String(receiptNumber || primary.receipt), 50, 61);

      // User Rule: If container no. not in DB, do NOT show container no
      const primaryHasContainer = Boolean(
        primary.container &&
        primary.container !== '-' &&
        !primary.container.toLowerCase().includes('pending') &&
        !primary.container.toLowerCase().includes('warehouse') &&
        !primary.container.toLowerCase().includes('not loaded')
      );

      doc.setFont('helvetica', 'bold');
      doc.text('Container:', 110, 61);
      doc.setFont('helvetica', 'normal');
      doc.text(primaryHasContainer ? String(primary.container) : '-', 145, 61);

      const anyDelivered = shipments.some((s) => s.isDelivered || (s.status && s.status.toLowerCase().includes('deliver')) || s.deliveryDate);
      const deliveryDateVal = shipments.find((s) => s.deliveryDate)?.deliveryDate || primary.deliveryDate || '';

      doc.setFont('helvetica', 'bold');
      doc.text('Status:', 18, 69);
      doc.setFont('helvetica', 'normal');
      doc.text(anyDelivered ? 'Delivered' : 'In Transit', 50, 69);

      doc.setFont('helvetica', 'bold');
      doc.text('ETA Date:', 110, 69);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(217, 119, 6); // Highlight ETA in Amber
      doc.text(String(formatGlobalDate(primary.eta) || primary.dateOfDelivery || 'Pending'), 145, 69);
      doc.setTextColor(15, 23, 42);

      doc.setFont('helvetica', 'bold');
      doc.text('Loading Warehouse:', 18, 77);
      doc.setFont('helvetica', 'normal');
      doc.text(String(primary.warehouse || 'China Warehouse'), 50, 77);

      if (anyDelivered && deliveryDateVal) {
        doc.setFont('helvetica', 'bold');
        doc.text('Delivered Date:', 110, 77);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(16, 185, 129); // Green
        doc.text(String(formatGlobalDate(deliveryDateVal)), 145, 77);
        doc.setTextColor(15, 23, 42);
      }

      doc.setFont('helvetica', 'bold');
      doc.text('Cargo Marks:', 18, 85);
      doc.setFont('helvetica', 'normal');
      const marksStr = [primary.mainMarka ? `Main: ${primary.mainMarka}` : '', (primary.subMarka && primary.subMarka !== '??') ? `Sub: ${primary.subMarka}` : ''].filter(Boolean).join(' | ') || 'N/A';
      doc.text(marksStr, 50, 85);

      // Manifest Table
      const headers = ['#', 'Item / Commodity Name', 'Cargo Marks', 'Cartons (Qty)', 'Weight (KG)', 'Volume (CBM)', 'Container', anyDelivered ? 'ETA / Delivered Date' : 'Estimated Arrival (ETA)'];
      const body = shipments.map((s, idx) => {
        const etaStr = formatGlobalDate(s.eta) || s.dateOfDelivery || 'Pending';
        const isItemDeliv = Boolean(s.isDelivered || s.deliveryDate || (s.status && s.status.toLowerCase().includes('deliver')));
        const delivStr = s.deliveryDate ? formatGlobalDate(s.deliveryDate) : '';
        const lines: string[] = [];
        lines.push(`ETA: ${etaStr}`);
        if (isItemDeliv && delivStr) lines.push(`Delivered: ${delivStr}`);
        const dateColDisplay = lines.join('\n');

        const hasRowContainer = Boolean(
          s.container &&
          s.container !== '-' &&
          !s.container.toLowerCase().includes('pending') &&
          !s.container.toLowerCase().includes('warehouse') &&
          !s.container.toLowerCase().includes('not loaded')
        );

        return [
          idx + 1,
          translateToEnglish(s.english || s.commodity || 'General Cargo'),
          [s.mainMarka ? `M:${s.mainMarka}` : '', (s.subMarka && s.subMarka !== '??') ? `S:${s.subMarka}` : ''].filter(Boolean).join(' ') || 'N/A',
          `${s.quantity || s.cartons || '0'} CTN`,
          s.weight ? `${s.weight} KG` : 'N/A',
          formatCBM(s.volume),
          hasRowContainer ? s.container : '-',
          dateColDisplay,
        ];
      });

      autoTable(doc, {
        head: [headers],
        body: body,
        startY: 100,
        theme: 'grid',
        headStyles: { fillColor: [11, 25, 44], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
        styles: { fontSize: 8, cellPadding: 2.5 },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });

      const finalY = (doc as any).lastAutoTable?.finalY || 150;

      // Note & Confidentiality Disclaimer
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.setFont('helvetica', 'italic');
      doc.text(
        'Note: Official cargo tracking slip. Expected delivery dates include standard port customs clearance turnaround.',
        14,
        finalY + 10
      );
      doc.text(
        'For delivery inquiries or support, please contact +91 9355456060 or info@usinternationallogistics.com.',
        14,
        finalY + 15
      );

      doc.save(`USI_Receipt_${receiptNumber || 'Cargo'}.pdf`);
    } catch (err: any) {
      console.error('PDF generation error:', err);
      alert('Unable to generate PDF: ' + (err?.message || 'Error occurred'));
    }
  };

  // Results state
  const [receiptResult, setReceiptResult] = useState<any | null>(null);
  const [containerResult, setContainerResult] = useState<any | null>(null);

  // Typesense Autocomplete & Instant Suggestions
  const [typesenseSuggestions, setTypesenseSuggestions] = useState<Array<{
    type: 'receipt' | 'container';
    id: string;
    title: string;
    subtitle: string;
    value: string;
  }>>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const suggestionsBoxRef = useRef<HTMLDivElement>(null);

  // FAQ Accordion state
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);

  // Debounced Typesense Autocomplete Suggestions (Containers only; Receipts are strictly confidential documents)
  useEffect(() => {
    if (activeTab === 'receipt' || heroWidgetTab !== 'track') {
      setTypesenseSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    const q = searchQuery.trim();
    if (!q || q.length < 2) {
      setTypesenseSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&type=container&limit=6`);
        if (res.ok) {
          const data = await res.json();
          const items = (data.results || []).map((c: any) => ({
            type: 'container' as const,
            id: c.id || c.container,
            title: `Container ${c.container}`,
            subtitle: `Status: ${c.status || 'In Transit'}`,
            value: c.container,
          }));
          setTypesenseSuggestions(items);
          setShowSuggestions(items.length > 0);
        }
      } catch {
        // ignore
      }
    }, 200);

    return () => clearTimeout(timer);
  }, [searchQuery, activeTab, heroWidgetTab]);

  // Click outside to dismiss suggestions
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (suggestionsBoxRef.current && !suggestionsBoxRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const performDirectSearch = async (queryInput: string, targetTab: 'receipt' | 'container', cartons?: number) => {
    if (!queryInput) return;
    setIsLoading(true);
    setError(null);
    if (!cartons) {
      setReceiptResult(null);
      setContainerResult(null);
    }
    setShowSuggestions(false);

    try {
      if (targetTab === 'receipt') {
        const gqlQuery = `
          query TrackReceipt($receipt: String!, $cartons: Int) {
            trackByReceipt(receipt: $receipt, cartons: $cartons) {
              success
              count
              receipt
              isSplit
              requiresCartonVerification
              message
              warehouseReceipt {
                id
                receipt
                party
                warehouse
                warehouseEntry
                date
                quantity
                loadedQuantity
                remainingQuantity
                commodity
                chinese
                english
                packaging
                mainMarka
                subMarka
                weight
                volume
                status
                deliveryDate
                isDelivered
              }
              shipments {
                id
                receipt
                party
                container
                english
                chinese
                commodity
                quantity
                weight
                volume
                warehouse
                stockstatus
                packaging
                subMarka
                mainMarka
                status
                portDate
                eta
                dateOfDelivery
                deliveryDate
                isDelivered
                daysToDeliver
                isSplit
                splitIndex
                originalTotalQuantity
              }
            }
          }
        `;

        const response = await fetchGraphQL(gqlQuery, { receipt: queryInput, cartons: cartons || undefined });

        if (response.data?.trackByReceipt) {
          const trackData = response.data.trackByReceipt;
          if (trackData.requiresCartonVerification) {
            setPendingCartonReceipt(queryInput);
            setCartonVerificationError(null);
            setIsLoading(false);
            return;
          }

          const hasCargo = (trackData.shipments && trackData.shipments.length > 0) || trackData.warehouseReceipt;
          if (!hasCargo && !cartons) {
            // Smart Fallback: User might have entered a Container number while on receipt tab (e.g. USSI-300 or MSCU...)
            const containerRes = await fetch(`/api/track/container?container=${encodeURIComponent(queryInput)}`);
            const cData = await containerRes.json();
            if (containerRes.ok && cData.container) {
              setActiveTab('container');
              setContainerResult(cData);
              setPendingCartonReceipt(null);
              setCartonVerificationError(null);
              setIsLoading(false);
              return;
            }
          }

          setReceiptResult(trackData);
          setPendingCartonReceipt(null);
          setCartonVerificationError(null);
        } else if (response.errors && response.errors.length > 0) {
          const url = `/api/track/receipt?receipt=${encodeURIComponent(queryInput)}${cartons ? `&cartons=${encodeURIComponent(cartons)}` : ''}`;
          const res = await fetch(url);
          const data = await res.json();
          if (data.requiresCartonVerification) {
            setPendingCartonReceipt(queryInput);
            setCartonVerificationError(data.error || null);
            setIsLoading(false);
            return;
          }
          if (res.ok && ((data.shipments && data.shipments.length > 0) || data.warehouseReceipt)) {
            setReceiptResult(data);
            setPendingCartonReceipt(null);
            setCartonVerificationError(null);
          } else {
            // Smart Fallback: Check if user entered a container alias/number while on receipt tab
            const containerRes = await fetch(`/api/track/container?container=${encodeURIComponent(queryInput)}`);
            const cData = await containerRes.json();
            if (containerRes.ok && cData.container) {
              setActiveTab('container');
              setContainerResult(cData);
              setPendingCartonReceipt(null);
              setCartonVerificationError(null);
            } else {
              if (pendingCartonReceipt || cartons) {
                setCartonVerificationError(data.error || response.errors[0].message);
              } else {
                throw new Error(data.error || response.errors[0].message);
              }
            }
          }
        }
      } else {
        const gqlQuery = `
          query TrackContainer($container: String!) {
            trackByContainer(container: $container) {
              success
              container
              portDate
              eta
              dateOfDelivery
              deliveryDate
              isDelivered
              daysToDeliver
              status
              shippedFrom
              shippedTo
              currentLocation
              destinationDate
              vesselName
              voyageNumber
              formattedArrivalMessage
              daysRemaining
              shipments {
                id
                receipt
                english
                commodity
                quantity
                weight
                volume
                status
                deliveryDate
                isDelivered
              }
            }
          }
        `;

        const response = await fetchGraphQL(gqlQuery, { container: queryInput });

        if (response.errors && response.errors.length > 0) {
          const res = await fetch(`/api/track/container?container=${encodeURIComponent(queryInput)}`);
          const data = await res.json();
          if (res.ok && data.container) {
            setContainerResult(data);
          } else {
            // Smart Fallback: Check if user entered a receipt number while on container tab
            const receiptRes = await fetch(`/api/track/receipt?receipt=${encodeURIComponent(queryInput)}`);
            const rData = await receiptRes.json();
            if (receiptRes.ok && rData.shipments && rData.shipments.length > 0) {
              setActiveTab('receipt');
              setReceiptResult(rData);
            } else {
              throw new Error(data.error || response.errors[0].message);
            }
          }
        } else if (response.data?.trackByContainer) {
          setContainerResult(response.data.trackByContainer);
        }
      }
    } catch (err: any) {
      setError(err.message || 'An unexpected tracking error occurred');
    } finally {
      setIsLoading(false);
      setTimeout(() => {
        document.getElementById('results-section')?.scrollIntoView({ behavior: 'smooth' });
      }, 50);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanQ = searchQuery.trim();
    if (!cleanQ) return;

    // Smart Container Detection: If query looks like a container number (e.g. USSI-300, USI-01, MSCU1234567, MEDU...)
    const isContainerPattern = /^(USI|USSI)[-_\s]?\d+/i.test(cleanQ) || /^[A-Z]{4}\d{7}$/i.test(cleanQ);
    const targetTab = (activeTab === 'receipt' && isContainerPattern) ? 'container' : activeTab;
    if (targetTab !== activeTab) {
      setActiveTab('container');
    }

    performDirectSearch(cleanQ, targetTab);
  };

  const handleSelectSuggestion = (suggestion: { type: 'receipt' | 'container'; value: string }) => {
    setSearchQuery(suggestion.value);
    setActiveTab(suggestion.type);
    setShowSuggestions(false);
    performDirectSearch(suggestion.value, suggestion.type);
  };

  const receiptShipmentsList = receiptResult?.shipments || [];
  const whReceipt = receiptResult?.warehouseReceipt;

  // Aggregate loading allocation per container
  // User rule: "if container no. not avail in any receipt no. in db then not show container no. only show eta in public link"
  const containerMap = new Map<string, {
    container: string;
    hasContainer: boolean;
    quantity: number;
    portDate?: string | null;
    eta: string;
    dateOfDelivery: string;
    items: any[];
    weight: number;
    volume: number;
    isDelivered: boolean;
    deliveryDate?: string;
    daysToDeliver?: number | null;
  }>();

  for (const s of receiptShipmentsList) {
    const rawC = (s.container || '').trim();
    const hasRealCont = Boolean(
      rawC &&
      rawC !== '-' &&
      rawC.toLowerCase() !== 'unassigned' &&
      !rawC.toLowerCase().includes('pending') &&
      !rawC.toLowerCase().includes('warehouse') &&
      !rawC.toLowerCase().includes('not loaded')
    );

    const cKey = hasRealCont ? rawC : '__UNALLOCATED__';
    const isItemDeliv = Boolean(s.isDelivered || (s.status && s.status.toLowerCase().includes('deliver')) || s.deliveryDate);
    const delivDate = s.deliveryDate || (isItemDeliv ? s.dateOfDelivery : '');
    const etaDate = formatGlobalDate(s.eta) || s.dateOfDelivery || 'Pending';
    const portDateVal = s.portDate ? (formatGlobalDate(s.portDate) || s.portDate) : (s.rawEta ? (formatGlobalDate(s.rawEta) || s.rawEta) : null);

    if (!containerMap.has(cKey)) {
      containerMap.set(cKey, {
        container: hasRealCont ? rawC : '',
        hasContainer: hasRealCont,
        quantity: 0,
        portDate: portDateVal,
        eta: etaDate,
        dateOfDelivery: s.dateOfDelivery || etaDate,
        items: [],
        weight: 0,
        volume: 0,
        isDelivered: isItemDeliv,
        deliveryDate: delivDate,
        daysToDeliver: s.daysToDeliver ?? null,
      });
    }
    const entry = containerMap.get(cKey)!;
    const q = parseInt(String(s.quantity || s.cartons || 0), 10) || 0;
    const w = parseFloat(String(s.weight || 0)) || 0;
    const v = parseFloat(String(s.volume || 0).replace(/cbm|m3/gi, '')) || 0;
    entry.quantity += q;
    entry.weight += w;
    entry.volume += v;
    entry.items.push(s);

    if (!entry.portDate && portDateVal) {
      entry.portDate = portDateVal;
    }
    if (isItemDeliv) {
      entry.isDelivered = true;
      if (delivDate) {
        entry.deliveryDate = delivDate;
      }
    }
    if (s.daysToDeliver !== null && s.daysToDeliver !== undefined) {
      entry.daysToDeliver = s.daysToDeliver;
    }
    if (entry.eta === 'Pending' && s.eta) {
      entry.eta = formatGlobalDate(s.eta);
    }
  }

  const containerBreakdown = Array.from(containerMap.values());
  const actualContainers = containerBreakdown.filter(c => c.hasContainer);
  const totalLoadedCartons = actualContainers.reduce((sum, c) => sum + c.quantity, 0);
  const totalInwardCartons = whReceipt?.quantity !== undefined
    ? whReceipt.quantity
    : (receiptShipmentsList[0]?.originalTotalQuantity ? parseInt(String(receiptShipmentsList[0].originalTotalQuantity), 10) : totalLoadedCartons);
  const remainingWarehouseCartons = whReceipt?.remainingQuantity !== undefined
    ? whReceipt.remainingQuantity
    : Math.max(0, totalInwardCartons - totalLoadedCartons);
  const distinctContainersCount = actualContainers.length;

  const anyDeliveredInReceipt = containerBreakdown.some((c) => c.isDelivered) || Boolean(whReceipt?.isDelivered);
  const allDeliveredInReceipt = distinctContainersCount > 0 && containerBreakdown.every((c) => c.isDelivered) && remainingWarehouseCartons === 0;
  const receiptDeliveryDate = whReceipt?.deliveryDate || containerBreakdown.find((c) => c.deliveryDate)?.deliveryDate || '';

  const primaryGoods = whReceipt || receiptShipmentsList[0] || {};
  const partyName = whReceipt?.party || receiptShipmentsList[0]?.party || 'General Party';
  const commodityName = translateToEnglish(primaryGoods.english || primaryGoods.commodity || 'General Cargo');
  const chineseCommodity = primaryGoods.chinese && primaryGoods.chinese !== commodityName ? primaryGoods.chinese : '';
  const packagingType = primaryGoods.packaging || 'Carton';
  const warehouseLocation = whReceipt?.warehouse || receiptShipmentsList[0]?.warehouse || 'China Warehouse';
  const marksSummary = [
    primaryGoods.mainMarka ? `Main: ${primaryGoods.mainMarka}` : '',
    primaryGoods.subMarka && primaryGoods.subMarka !== '??' ? `Sub: ${primaryGoods.subMarka}` : ''
  ].filter(Boolean).join(' | ') || 'N/A';


  // Instant Quote Calculation
  const calculateQuote = () => {
    const cbm = parseFloat(quoteCbm) || 1;
    const isDelhi = quoteDestination.includes('Delhi');
    if (quoteContainerType === '20GP') {
      const ocean = isDelhi ? 2450 : 1850;
      const thc = 220;
      const doc = 90;
      return {
        ocean,
        thc,
        doc,
        total: ocean + thc + doc,
        note: 'FCL 20ft General Purpose Standard Container (~28 CBM / 21,500 KG)',
      };
    }
    if (quoteContainerType === '40HQ') {
      const ocean = isDelhi ? 3650 : 2850;
      const thc = 310;
      const doc = 90;
      return {
        ocean,
        thc,
        doc,
        total: ocean + thc + doc,
        note: 'FCL 40ft High Cube Container (~68 CBM / 26,500 KG)',
      };
    }
    // LCL Groupage
    const ratePerCbm = isDelhi ? 135 : 95;
    const ocean = Math.round(cbm * ratePerCbm);
    const thc = Math.round(cbm * 18);
    const doc = 45;
    return {
      ocean,
      thc,
      doc,
      total: ocean + thc + doc,
      note: `LCL Consolidated Groupage for ${cbm} CBM (~$${ratePerCbm}/CBM rate)`,
    };
  };

  const calculatedQuote = calculateQuote();

  const handleBookingSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingForm.commodity || !bookingForm.contact) return;
    const ref = `USI-BOOK-${Math.floor(100000 + Math.random() * 900000)}`;
    setBookingRef(ref);
    setBookingSubmitted(true);
  };

  const faqs = [
    {
      q: 'How is the ETA Date calculated on the public tracking portal?',
      a: 'The ETA Date shows the actual estimated delivery arrival date tracked directly from live carrier schedules (including MSC and partner lines) and logistics operations without arbitrary buffer delays.',
    },
    {
      q: 'Why is the container number sometimes omitted for a receipt?',
      a: 'If a receipt has arrived at our China warehouse but is awaiting container stuffing or assignment in the database, the public tracker displays the expected arrival ETA while leaving the container number clear until formally sealed.',
    },
    {
      q: 'Can I track multiple cargo packages with a single Receipt Number?',
      a: 'Yes! Importers frequently clear multiple goods under the same receipt. Entering your Receipt / Bill Number will display all associated cargo items across all containers.',
    },
    {
      q: 'Can I check official carrier tracking on MSC (msc.com)?',
      a: 'Yes! For ocean container tracking, our portal provides direct links to MSC Mediterranean Shipping Company (msc.com) and Indian Railway Logistics Data Bank (ldb.co.in).',
    },
    {
      q: 'What shipping lines are supported by our real-time tracking engine?',
      a: 'Our API engine supports major ocean shipping lines including MSC (Mediterranean Shipping Company), Maersk, HMM, Hapag-Lloyd, COSCO, ONE, Evergreen, and CMA CGM.',
    },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-100 text-slate-800 font-sans">
      {/* 1. Top Utility & Global Carrier Bar (MSC-Inspired Maritime Prestige) */}
      <div className="bg-slate-950 text-slate-300 border-b border-slate-800 text-xs py-2 px-3 sm:px-8">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-4 gap-y-1">
            <a href="tel:09355456060" className="flex items-center space-x-1.5 hover:text-amber-400 transition font-semibold">
              <Phone className="w-3.5 h-3.5 text-amber-500" />
              <span>+91 9355456060</span>
            </a>
            <a href="mailto:info@usinternationallogistics.com" className="flex items-center space-x-1.5 hover:text-amber-400 transition font-semibold">
              <Mail className="w-3.5 h-3.5 text-amber-500" />
              <span className="truncate max-w-[200px] sm:max-w-none">info@usinternationallogistics.com</span>
            </a>
            <div className="hidden md:flex items-center space-x-1.5 text-slate-400 font-medium">
              <MapPin className="w-3.5 h-3.5 text-amber-500" />
              <span>Sector-7, Rohini West, New Delhi - 110085</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <a
              href="https://www.msc.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="bg-amber-500/20 text-amber-300 hover:text-white border border-amber-500/40 px-2.5 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 transition"
              title="Visit official MSC Mediterranean Shipping Company website"
            >
              <Ship className="w-3 h-3 text-amber-400" />
              <span>MSC Carrier Partner (msc.com)</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
            <span className="bg-red-600/20 text-red-400 border border-red-500/30 px-2.5 py-0.5 rounded text-[11px] font-bold flex items-center gap-1">
              <Globe className="w-3 h-3 text-red-400" />
              <span>China to India Trade</span>
            </span>
            <Link href="/clearance/login" className="flex items-center space-x-1 hover:text-white transition font-bold text-sky-300 bg-slate-900 border border-sky-800/60 px-2.5 py-0.5 rounded">
              <FileText className="w-3.5 h-3.5 text-sky-400" />
              <span>Clearance Desk</span>
            </Link>
            <Link href="/admin/login" className="flex items-center space-x-1 hover:text-white transition font-bold text-slate-300 bg-slate-900 border border-slate-800 px-2.5 py-0.5 rounded">
              <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
              <span>Admin Portal</span>
            </Link>
          </div>
        </div>
      </div>

      {/* 2. Main Navigation Bar (Clean Enterprise Header) */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-40 shadow-sm">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 h-16 sm:h-20 flex items-center justify-between">
          <div className="flex items-center space-x-2.5 sm:space-x-3">
            <div className="bg-slate-950 border-2 border-amber-500 p-2 sm:p-2.5 rounded-xl sm:rounded-2xl text-amber-400 shadow-md">
              <Ship className="w-5 h-5 sm:w-7 sm:h-7" />
            </div>
            <div>
              <div className="flex items-center space-x-1 sm:space-x-1.5">
                <span className="font-black text-sm sm:text-xl tracking-tight text-slate-950">US INTERNATIONAL</span>
                <span className="font-black text-sm sm:text-xl tracking-tight text-amber-500">LOGISTICS</span>
              </div>
              <p className="text-[9px] sm:text-[11px] text-slate-500 font-bold uppercase tracking-wider hidden xs:block">
                Global Ocean &amp; Cargo Forwarding • China to India Express
              </p>
            </div>
          </div>

          <nav className="hidden lg:flex items-center space-x-7 text-sm font-bold text-slate-700">
            <button
              onClick={() => {
                setHeroWidgetTab('track');
                document.getElementById('ebusiness-widget')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className={`hover:text-amber-600 transition flex items-center space-x-1.5 ${
                heroWidgetTab === 'track' ? 'text-amber-600 font-black' : ''
              }`}
            >
              <Search className="w-4 h-4" />
              <span>Track Shipment</span>
            </button>
            <button
              onClick={() => {
                setHeroWidgetTab('quote');
                document.getElementById('ebusiness-widget')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className={`hover:text-amber-600 transition flex items-center space-x-1.5 ${
                heroWidgetTab === 'quote' ? 'text-amber-600 font-black' : ''
              }`}
            >
              <Calculator className="w-4 h-4" />
              <span>Instant Quote</span>
            </button>
            <a href="#services" className="hover:text-amber-600 transition">Services</a>
            <a href="#reviews" className="hover:text-amber-600 transition">Reviews</a>
            <a href="#faq" className="hover:text-amber-600 transition">FAQs</a>
          </nav>

          <div className="flex items-center space-x-2 sm:space-x-3">
            <button
              type="button"
              onClick={() => {
                setHeroWidgetTab('track');
                const el = document.getElementById('ebusiness-widget');
                if (el) el.scrollIntoView({ behavior: 'smooth' });
              }}
              className="hidden sm:inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 border border-amber-300 font-bold text-xs transition cursor-pointer"
              title="Track on US International Logistics"
            >
              <Ship className="w-3.5 h-3.5 text-amber-600" />
              <span>Track US International Logistics</span>
            </button>

            <Link
              href="/admin/login"
              className="px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-xl sm:rounded-2xl bg-slate-950 hover:bg-amber-500 hover:text-slate-950 text-white font-bold text-xs tracking-wide transition shadow-md flex items-center space-x-1.5 sm:space-x-2"
            >
              <ShieldCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
              <span>Sign In</span>
            </Link>
          </div>
        </div>
      </header>

      {/* 3. Hero Section with Interactive MSC-Style E-Business Widget */}
      <main className="flex-1 space-y-12 sm:space-y-16 pb-16">
        <section className="relative bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950 text-white py-10 sm:py-16 px-3 sm:px-6 lg:px-8 border-b border-slate-800 overflow-hidden">
          {/* Subtle Maritime Glow Background */}
          <div className="absolute top-0 right-1/4 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none"></div>
          <div className="absolute bottom-0 left-1/4 w-96 h-96 bg-blue-600/10 rounded-full blur-3xl pointer-events-none"></div>

          <div className="max-w-7xl mx-auto space-y-8 sm:space-y-10 relative z-10">
            {/* Header Caption */}
            <div className="text-center max-w-3xl mx-auto space-y-3 sm:space-y-4">
              <div className="inline-flex items-center space-x-2 px-3.5 py-1.5 rounded-full bg-amber-500/15 border border-amber-400/30 text-amber-300 text-[11px] sm:text-xs font-bold uppercase tracking-wider">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                <span>Global Maritime Logistics • China to India Corridors</span>
              </div>
              <h1 className="text-2xl sm:text-4xl md:text-5xl font-black text-white tracking-tight leading-tight">
                Global Ocean &amp; Air Freight Solutions
              </h1>
              <p className="text-slate-300 text-xs sm:text-base leading-relaxed">
                Experience enterprise-grade digital logistics inspired by global carrier standards. Track shipments, get instant freight quotes, or book cargo directly.
              </p>
            </div>

            {/* THE MSC-STYLE E-BUSINESS FLOATING WIDGET */}
            <div id="ebusiness-widget" className="max-w-4xl mx-auto bg-white text-slate-900 rounded-2xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
              {/* Core E-Business Tabs */}
              <div className="grid grid-cols-3 bg-slate-900 text-slate-300 border-b border-slate-800">
                <button
                  type="button"
                  onClick={() => setHeroWidgetTab('track')}
                  className={`py-3.5 sm:py-4 px-3 text-xs sm:text-sm font-bold flex items-center justify-center space-x-2 transition border-b-4 ${
                    heroWidgetTab === 'track'
                      ? 'border-amber-500 bg-white text-slate-950 shadow-inner'
                      : 'border-transparent text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Search className={`w-4 h-4 ${heroWidgetTab === 'track' ? 'text-amber-500' : 'text-slate-400'}`} />
                  <span>Track a shipment</span>
                </button>

                <button
                  type="button"
                  onClick={() => setHeroWidgetTab('quote')}
                  className={`py-3.5 sm:py-4 px-3 text-xs sm:text-sm font-bold flex items-center justify-center space-x-2 transition border-b-4 ${
                    heroWidgetTab === 'quote'
                      ? 'border-amber-500 bg-white text-slate-950 shadow-inner'
                      : 'border-transparent text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <TrendingUp className={`w-4 h-4 ${heroWidgetTab === 'quote' ? 'text-amber-500' : 'text-slate-400'}`} />
                  <span>Instant quote</span>
                </button>

                <button
                  type="button"
                  onClick={() => setHeroWidgetTab('book')}
                  className={`py-3.5 sm:py-4 px-3 text-xs sm:text-sm font-bold flex items-center justify-center space-x-2 transition border-b-4 ${
                    heroWidgetTab === 'book'
                      ? 'border-amber-500 bg-white text-slate-950 shadow-inner'
                      : 'border-transparent text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <FileText className={`w-4 h-4 ${heroWidgetTab === 'book' ? 'text-amber-500' : 'text-slate-400'}`} />
                  <span>Book a shipment</span>
                </button>
              </div>

              {/* TAB 1: TRACK A SHIPMENT */}
              {heroWidgetTab === 'track' && (
                <div className="p-4 sm:p-8 space-y-5 animate-fadeIn">
                  {/* Sub-modes: By Receipt (Bill No) vs By Container No */}
                  <div className="flex border border-slate-200 bg-slate-100 p-1 rounded-xl sm:rounded-2xl gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('receipt');
                        setError(null);
                        setReceiptResult(null);
                        setContainerResult(null);
                        setSearchQuery('');
                      }}
                      className={`flex-1 py-2 sm:py-2.5 px-3 rounded-lg sm:rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center space-x-1.5 transition ${
                        activeTab === 'receipt'
                          ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5 text-amber-600" />
                      <span>Search by Receipt / Bill No.</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('container');
                        setError(null);
                        setReceiptResult(null);
                        setContainerResult(null);
                        setSearchQuery('');
                      }}
                      className={`flex-1 py-2 sm:py-2.5 px-3 rounded-lg sm:rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center space-x-1.5 transition ${
                        activeTab === 'container'
                          ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Box className="w-3.5 h-3.5 text-amber-600" />
                      <span>Search by Container No.</span>
                    </button>
                  </div>

                  {/* Search Form */}
                  <form onSubmit={handleSearch} className="space-y-4">
                    <div>
                      <label className="block text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                        {activeTab === 'receipt'
                          ? 'Enter Receipt / Bill of Lading Number (e.g., REC-1002)'
                          : 'Enter Container Number (e.g., USI-01 or MSCU1234567)'}
                      </label>
                      <div className="relative" ref={suggestionsBoxRef}>
                        <div className="relative flex items-center">
                          <input
                            type="text"
                            autoComplete="off"
                            autoCorrect="off"
                            spellCheck={false}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            onFocus={() => {
                              if (activeTab === 'container' && typesenseSuggestions.length > 0) {
                                setShowSuggestions(true);
                              }
                            }}
                            placeholder={
                              activeTab === 'receipt'
                                ? 'Enter exact Receipt Number (e.g., REC-1002)...'
                                : 'Enter Container Number (e.g., USI-01 or MSCU1234567)...'
                            }
                            className="w-full pl-10 sm:pl-12 pr-28 sm:pr-40 py-3.5 sm:py-4 rounded-xl sm:rounded-2xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-transparent text-base font-semibold text-slate-900 placeholder-slate-400 bg-slate-50"
                            required
                          />
                          <div className="absolute left-3.5 sm:left-4 text-slate-400 pointer-events-none">
                            <Search className="w-4 h-4 sm:w-5 sm:h-5 text-amber-500" />
                          </div>
                          <button
                            type="submit"
                            disabled={isLoading}
                            className="absolute right-1.5 sm:right-2 px-4 sm:px-6 py-2 sm:py-2.5 rounded-lg sm:rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs sm:text-sm transition shadow-md disabled:opacity-50 flex items-center space-x-1 sm:space-x-2"
                          >
                            {isLoading ? (
                              <>
                                <div className="w-3.5 h-3.5 sm:w-4 sm:h-4 border-2 border-slate-950 border-t-transparent rounded-full animate-spin"></div>
                                <span className="hidden sm:inline">Searching...</span>
                              </>
                            ) : (
                              <>
                                <span>Track Shipment</span>
                                <ArrowRight className="w-3.5 h-3.5" />
                              </>
                            )}
                          </button>
                        </div>

                        {/* Confidential Document Notice for Receipts */}
                        {activeTab === 'receipt' && (
                          <div className="flex items-center space-x-2 text-xs text-slate-500 mt-2.5 font-medium bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                            <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                            <span>
                              <strong className="text-slate-700">Confidential Cargo Document:</strong> Receipt Numbers do not autocomplete publicly to preserve privacy. Enter your exact receipt number printed on your warehouse slip.
                            </span>
                          </div>
                        )}

                        {/* Container Typesense Suggestions Dropdown (Only on Container Tab) */}
                        {activeTab === 'container' && showSuggestions && typesenseSuggestions.length > 0 && (
                          <div className="absolute left-0 right-0 top-full mt-2 bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden z-30 animate-fadeIn">
                            <div className="p-2.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                              <span>Instant Suggestions</span>
                              <span className="inline-flex items-center space-x-1 text-amber-600 font-bold">
                                <span>⚡ Typesense Search</span>
                              </span>
                            </div>
                            <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                              {typesenseSuggestions.map((s) => (
                                <button
                                  key={s.id}
                                  type="button"
                                  onClick={() => handleSelectSuggestion(s)}
                                  className="w-full px-4 py-3 text-left hover:bg-amber-50/60 transition flex items-center justify-between group"
                                >
                                  <div>
                                    <div className="font-mono font-bold text-sm text-slate-900 group-hover:text-amber-700">
                                      {s.title}
                                    </div>
                                    <div className="text-xs text-slate-500">{s.subtitle}</div>
                                  </div>
                                  <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 group-hover:bg-amber-100 group-hover:text-amber-800">
                                    {s.type}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {error && (
                      <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex items-start space-x-3 text-red-700 text-sm animate-fadeIn">
                        <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold">Tracking Query Error</p>
                          <p className="text-red-600 text-xs mt-0.5">{error}</p>
                        </div>
                      </div>
                    )}
                  </form>
                </div>
              )}



              {/* TAB 3: INSTANT QUOTE (Interactive Freight Estimator) */}
              {heroWidgetTab === 'quote' && (
                <div className="p-4 sm:p-8 space-y-6 animate-fadeIn">
                  <div className="border-b border-slate-100 pb-3">
                    <h3 className="font-extrabold text-base text-slate-900 flex items-center space-x-2">
                      <Calculator className="w-4 h-4 text-amber-500" />
                      <span>Instant Item Freight Rate &amp; Cost Estimator</span>
                    </h3>
                    <p className="text-xs text-slate-500">Enter any commodity or item name for an instant as-on-today estimated freight rate (India customs &amp; handling inclusive).</p>
                  </div>

                  {/* Public Item-Name Rate Lookup (ZERO History / ZERO Internal Costing) */}
                  <div className="bg-gradient-to-br from-amber-50 via-white to-slate-50 border border-amber-200 rounded-2xl p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={quoteItemName}
                        onChange={(e) => setQuoteItemName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleEstimatePublicItemRate(); }}
                        placeholder="Enter Item Name (e.g. LED Charger, Solar Panel, Kids Toys, Spare Parts)..."
                        className="flex-1 px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                      <button
                        type="button"
                        disabled={itemEstimateLoading || quoteItemName.trim().length < 2}
                        onClick={() => handleEstimatePublicItemRate()}
                        className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-black text-xs transition shadow-sm flex items-center justify-center space-x-1.5 shrink-0 cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>{itemEstimateLoading ? 'Checking Rate...' : 'Get Item Rate'}</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-bold text-slate-500 uppercase mr-1">Popular Items:</span>
                      {['LED Charger', 'Kids Plastic Toys', 'Solar Panel', 'Hardware Tools', 'Sports Shoes'].map((sample) => (
                        <button
                          key={sample}
                          type="button"
                          onClick={() => handleEstimatePublicItemRate(sample)}
                          className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-slate-200 text-[10px] font-bold text-slate-700 cursor-pointer transition"
                        >
                          {sample}
                        </button>
                      ))}
                    </div>

                    {itemEstimateError && (
                      <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                        {itemEstimateError}
                      </div>
                    )}

                    {itemEstimateResult && (
                      <div className="bg-slate-950 text-white rounded-xl p-4 border border-slate-800 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                          <div>
                            <span className="text-[10px] font-bold uppercase text-amber-400">As-On-Today Public Rate Estimate • {itemEstimateResult.asOfDate}</span>
                            <div className="text-sm font-black text-white">{itemEstimateResult.itemName}</div>
                          </div>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 font-bold">
                            {itemEstimateResult.matchedCategory}
                          </span>
                        </div>
                        <div className={`grid grid-cols-1 gap-2.5 ${itemEstimateResult.ratePerPiece ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
                          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
                            <span className="text-[10px] text-slate-400 uppercase block font-bold">Weight-Basis Rate (Per KG)</span>
                            <span className="text-lg font-black font-mono text-amber-400">
                              ₹{Number(itemEstimateResult.ratePerKg?.low || 0).toLocaleString('en-IN')} – ₹{Number(itemEstimateResult.ratePerKg?.high || 0).toLocaleString('en-IN')} <span className="text-xs text-slate-400">/ KG</span>
                            </span>
                          </div>
                          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
                            <span className="text-[10px] text-slate-400 uppercase block font-bold">Volume-Basis Rate (Per CBM)</span>
                            <span className="text-lg font-black font-mono text-emerald-400">
                              ₹{Number(itemEstimateResult.ratePerCbm?.low || 0).toLocaleString('en-IN')} – ₹{Number(itemEstimateResult.ratePerCbm?.high || 0).toLocaleString('en-IN')} <span className="text-xs text-slate-400">/ CBM</span>
                            </span>
                          </div>
                          {itemEstimateResult.ratePerPiece && (
                            <div className="bg-slate-900 border border-indigo-700/60 rounded-xl p-3">
                              <span className="text-[10px] text-indigo-300 uppercase block font-bold">Customs Piece-Wise (Per Unit)</span>
                              <span className="text-lg font-black font-mono text-indigo-300">
                                ₹{Number(itemEstimateResult.ratePerPiece?.low || 0).toLocaleString('en-IN')} – ₹{Number(itemEstimateResult.ratePerPiece?.high || 0).toLocaleString('en-IN')} <span className="text-xs text-slate-400">/ PCS</span>
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Step 2: Optional Packing List Details (Weight, CBM, Total Units) -> 200 kg/CBM exact quote */}
                        <div className="bg-slate-900/90 border border-amber-500/30 rounded-xl p-3 space-y-2">
                          <div className="text-[11px] font-bold text-amber-300">
                            {itemEstimateResult.hasExactDimensions
                              ? itemEstimateResult.tailoredRateNote
                              : itemEstimateResult.packingPromptMessage}
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={quoteItemWeightKg}
                              onChange={(e) => setQuoteItemWeightKg(e.target.value)}
                              placeholder="Weight (KG)"
                              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono"
                            />
                            <input
                              type="number"
                              min="0"
                              step="0.1"
                              value={quoteItemVolumeCbm}
                              onChange={(e) => setQuoteItemVolumeCbm(e.target.value)}
                              placeholder="Volume (CBM)"
                              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono"
                            />
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={quoteItemPieces}
                              onChange={(e) => setQuoteItemPieces(e.target.value)}
                              placeholder="Units / PCS (Opt.)"
                              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white font-mono"
                            />
                            <button
                              type="button"
                              disabled={itemEstimateLoading}
                              onClick={() => handleEstimatePublicItemRate(undefined, true)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black cursor-pointer"
                            >
                              Confirm Exact Rate
                            </button>
                          </div>
                        </div>

                        <p className="text-[11px] text-slate-300">{itemEstimateResult.clearanceNote}</p>
                        <p className="text-[10px] text-slate-400 italic">{itemEstimateResult.disclaimer}</p>
                      </div>
                    )}
                  </div>

                  {/* Mode Selector */}
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setQuoteContainerType('40HQ')}
                      className={`p-3 rounded-xl border text-center transition ${
                        quoteContainerType === '40HQ'
                          ? 'border-amber-500 bg-amber-50/80 text-amber-950 font-black shadow-xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 font-bold'
                      }`}
                    >
                      <div className="text-xs uppercase">40' High Cube (HQ)</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">Most Popular (~68 CBM)</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setQuoteContainerType('20GP')}
                      className={`p-3 rounded-xl border text-center transition ${
                        quoteContainerType === '20GP'
                          ? 'border-amber-500 bg-amber-50/80 text-amber-950 font-black shadow-xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 font-bold'
                      }`}
                    >
                      <div className="text-xs uppercase">20' Standard (GP)</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">Heavy Cargo (~28 CBM)</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setQuoteContainerType('LCL')}
                      className={`p-3 rounded-xl border text-center transition ${
                        quoteContainerType === 'LCL'
                          ? 'border-amber-500 bg-amber-50/80 text-amber-950 font-black shadow-xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 font-bold'
                      }`}
                    >
                      <div className="text-xs uppercase">LCL Groupage</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">Pay-Per-CBM / Cartons</div>
                    </button>
                  </div>

                  {/* Route & Dimension Selectors */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                        Origin Port / City
                      </label>
                      <select
                        value={quoteOrigin}
                        onChange={(e) => setQuoteOrigin(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                      >
                        <option value="Ningbo (CNNGB)">Ningbo Port (CNNGB)</option>
                        <option value="Shanghai (CNSHA)">Shanghai Port (CNSHA)</option>
                        <option value="Guangzhou / Nansha (CNCAN)">Guangzhou / Nansha (CNCAN)</option>
                        <option value="Shenzhen (CNSZX)">Shenzhen / Yantian (CNSZX)</option>
                        <option value="Yiwu Hub">Yiwu Consolidation CFS</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                        Destination Gateway
                      </label>
                      <select
                        value={quoteDestination}
                        onChange={(e) => setQuoteDestination(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                      >
                        <option value="Nhava Sheva / JNPT (INNSA)">Nhava Sheva / JNPT (INNSA) - Mumbai</option>
                        <option value="Mundra Port (INMUN)">Mundra Port (INMUN) - Gujarat</option>
                        <option value="Delhi ICD Tughlakabad">Delhi ICD Tughlakabad (INDEL) - Rail Inward</option>
                        <option value="KATHUWAS, RJ">ICD Kathuwas (Rajasthan) - KATHUWAS, RJ</option>
                        <option value="Chennai Port (INMAA)">Chennai Port (INMAA) - South India</option>
                      </select>
                    </div>

                    {quoteContainerType === 'LCL' && (
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                          Total Volume (CBM)
                        </label>
                        <input
                          type="number"
                          min="0.5"
                          step="0.5"
                          value={quoteCbm}
                          onChange={(e) => setQuoteCbm(e.target.value)}
                          className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold font-mono text-slate-900"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                        Approx Gross Weight (KG)
                      </label>
                      <input
                        type="number"
                        min="10"
                        step="50"
                        value={quoteWeight}
                        onChange={(e) => setQuoteWeight(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold font-mono text-slate-900"
                      />
                    </div>
                  </div>

                  {/* Cost Calculation Result Box */}
                  <div className="bg-slate-900 text-white rounded-2xl p-5 border border-slate-800 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-amber-400 tracking-wider">Estimated Freight Calculation</span>
                        <div className="text-sm font-black text-slate-100">{quoteOrigin} → {quoteDestination}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-2xl sm:text-3xl font-black font-mono text-amber-400">
                          ${calculatedQuote.total.toLocaleString()} <span className="text-xs text-slate-400 font-normal">USD</span>
                        </div>
                        <div className="text-[10px] text-slate-400">Approx ₹{(calculatedQuote.total * 85.5).toLocaleString('en-IN')} INR</div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700">
                        <span className="text-[10px] text-slate-400 uppercase block">Ocean Freight</span>
                        <span className="font-mono font-bold text-white text-sm">${calculatedQuote.ocean}</span>
                      </div>
                      <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700">
                        <span className="text-[10px] text-slate-400 uppercase block">Terminal (THC)</span>
                        <span className="font-mono font-bold text-white text-sm">${calculatedQuote.thc}</span>
                      </div>
                      <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700">
                        <span className="text-[10px] text-slate-400 uppercase block">Port Doc &amp; Filing</span>
                        <span className="font-mono font-bold text-white text-sm">${calculatedQuote.doc}</span>
                      </div>
                    </div>

                    <p className="text-[11px] text-slate-400 italic">
                      {calculatedQuote.note}. Includes baseline customs documentation. Exact tariff depends on HS code classification.
                    </p>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      <a
                        href={`https://wa.me/919355456060?text=${encodeURIComponent(
                          `Hi, I want to book freight from ${quoteOrigin} to ${quoteDestination} (${quoteContainerType}, Est: $${calculatedQuote.total} USD). Please connect.`
                        )}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs transition shadow-md flex items-center space-x-1.5"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>Lock Rate on WhatsApp</span>
                      </a>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: BOOK A SHIPMENT (Quick Booking Request Form) */}
              {heroWidgetTab === 'book' && (
                <div className="p-4 sm:p-8 space-y-6 animate-fadeIn">
                  <div className="border-b border-slate-100 pb-3">
                    <h3 className="font-extrabold text-base text-slate-900 flex items-center space-x-2">
                      <FileCheck2 className="w-4 h-4 text-amber-500" />
                      <span>Book a Shipment / Dispatch Request</span>
                    </h3>
                    <p className="text-xs text-slate-500">Initiate ocean booking with direct carrier dispatchers between China and India.</p>
                  </div>

                  {bookingSubmitted ? (
                    <div className="p-6 rounded-2xl bg-emerald-50 border border-emerald-200 text-center space-y-3">
                      <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                      <h4 className="font-black text-lg text-emerald-950">Shipment Booking Inquiry Registered!</h4>
                      <p className="text-xs text-slate-600 max-w-md mx-auto">
                        Your reference number is <strong className="font-mono text-emerald-800 text-sm">{bookingRef}</strong>. Our logistics operations team will contact you within 30 minutes to confirm container stuffing.
                      </p>
                      <div className="pt-2 flex justify-center gap-3">
                        <a
                          href={`https://wa.me/919355456060?text=${encodeURIComponent(
                            `Hi, I have submitted Booking Ref: ${bookingRef} for ${bookingForm.commodity} (${bookingForm.cartons} CTN) from ${bookingForm.origin} to ${bookingForm.destination}. Please assist.`
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-sm inline-flex items-center space-x-1.5"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          <span>Forward to Dispatch Desk</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            setBookingSubmitted(false);
                            setBookingForm({ company: '', origin: 'Ningbo Warehouse', destination: 'Delhi NCR (ICD Tughlakabad)', commodity: '', cartons: '', contact: '' });
                          }}
                          className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded-xl"
                        >
                          New Booking
                        </button>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleBookingSubmit} className="space-y-4 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                            Company / Importer Name
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. Apex Imports Ltd."
                            value={bookingForm.company}
                            onChange={(e) => setBookingForm({ ...bookingForm, company: e.target.value })}
                            className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                            Contact Phone / WhatsApp
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="+91 98765 43210"
                            value={bookingForm.contact}
                            onChange={(e) => setBookingForm({ ...bookingForm, contact: e.target.value })}
                            className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                            China Origin Loading CFS
                          </label>
                          <select
                            value={bookingForm.origin}
                            onChange={(e) => setBookingForm({ ...bookingForm, origin: e.target.value })}
                            className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                          >
                            <option value="Ningbo Warehouse">Ningbo Warehouse (CNNGB)</option>
                            <option value="Yiwu Warehouse">Yiwu Warehouse CFS</option>
                            <option value="Guangzhou Warehouse">Guangzhou Warehouse (CNCAN)</option>
                            <option value="Shenzhen Warehouse">Shenzhen Warehouse (CNSZX)</option>
                            <option value="Shanghai Warehouse">Shanghai Warehouse (CNSHA)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                            India Destination Delivery Port / ICD
                          </label>
                          <select
                            value={bookingForm.destination}
                            onChange={(e) => setBookingForm({ ...bookingForm, destination: e.target.value })}
                            className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                          >
                            <option value="Delhi NCR (ICD Tughlakabad)">Delhi NCR (ICD Tughlakabad - Rail)</option>
                            <option value="KATHUWAS, RJ">ICD Kathuwas (Rajasthan) - KATHUWAS, RJ</option>
                            <option value="Nhava Sheva / JNPT (Mumbai)">Nhava Sheva / JNPT (Mumbai)</option>
                            <option value="Mundra Port (Gujarat)">Mundra Port (Gujarat)</option>
                            <option value="Chennai Port">Chennai Port (South India)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                            Commodity Description
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. Industrial Machinery, Consumer Electronics"
                            value={bookingForm.commodity}
                            onChange={(e) => setBookingForm({ ...bookingForm, commodity: e.target.value })}
                            className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                            Estimated Cartons (CTN)
                          </label>
                          <input
                            type="number"
                            min="1"
                            required
                            placeholder="e.g. 150"
                            value={bookingForm.cartons}
                            onChange={(e) => setBookingForm({ ...bookingForm, cartons: e.target.value })}
                            className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                          />
                        </div>
                      </div>

                      <div className="pt-2 flex justify-end">
                        <button
                          type="submit"
                          className="px-6 py-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs transition shadow-md flex items-center space-x-1.5"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Submit Cargo Booking</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

            {/* GLOBAL OCEAN CARRIER & LDB INTEGRATION STRIP (MSC Style) */}
            <div className="pt-4 max-w-4xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-slate-400 text-xs border-t border-slate-800/80">
              <span className="font-bold text-slate-300 flex items-center gap-1.5">
                <Ship className="w-4 h-4 text-amber-400" />
                <span>Connected Global Ocean Lines:</span>
              </span>
              <div className="flex flex-wrap items-center justify-center gap-3 font-semibold text-[11px]">
                <span className="bg-slate-900 px-3 py-1 rounded-full border border-amber-500/40 text-amber-300 font-bold">
                  MSC (Mediterranean Shipping Co)
                </span>
                <span className="bg-slate-900 px-2.5 py-1 rounded-full border border-slate-800 text-slate-300">
                  Maersk Line
                </span>
                <span className="bg-slate-900 px-2.5 py-1 rounded-full border border-slate-800 text-slate-300">
                  COSCO Shipping
                </span>
                <span className="bg-slate-900 px-2.5 py-1 rounded-full border border-slate-800 text-slate-300">
                  CMA CGM
                </span>
                <span className="bg-slate-900 px-2.5 py-1 rounded-full border border-slate-800 text-slate-300">
                  Hapag-Lloyd
                </span>
                <span className="bg-slate-900 px-2.5 py-1 rounded-full border border-emerald-500/30 text-emerald-400 font-bold">
                  🚆 Indian Railway LDB
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 4. Counter Statistics Section */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 text-center">
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-1">
              <div className="text-3xl sm:text-4xl font-black text-amber-500 font-mono">10,000+</div>
              <p className="text-xs font-bold text-slate-600 uppercase tracking-wider">Containers Handled</p>
            </div>
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-1">
              <div className="text-3xl sm:text-4xl font-black text-slate-900 font-mono">15+ Years</div>
              <p className="text-xs font-bold text-slate-600 uppercase tracking-wider">Maritime Experience</p>
            </div>
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-1">
              <div className="text-3xl sm:text-4xl font-black text-amber-500 font-mono">99.8%</div>
              <p className="text-xs font-bold text-slate-600 uppercase tracking-wider">Customs Success</p>
            </div>
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-1">
              <div className="text-3xl sm:text-4xl font-black text-slate-900 font-mono">24/7</div>
              <p className="text-xs font-bold text-slate-600 uppercase tracking-wider">Live ETA Engine</p>
            </div>
          </div>
        </section>

        {/* Carton Verification Card (When duplicate receipt found across multiple warehouses) */}
        {pendingCartonReceipt && (
          <section className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 animate-fadeIn mb-8">
            <div className="bg-white rounded-3xl border-2 border-amber-300 shadow-xl p-6 sm:p-8 space-y-5">
              <div className="flex items-start space-x-3.5">
                <div className="p-3 bg-amber-100 text-amber-800 rounded-2xl shrink-0">
                  <Boxes className="w-6 h-6 text-amber-700" />
                </div>
                <div>
                  <span className="text-[11px] font-black uppercase tracking-wider text-amber-800 bg-amber-100 px-2.5 py-0.5 rounded-full border border-amber-200">
                    Cargo Verification Required
                  </span>
                  <h3 className="text-lg font-black text-slate-900 mt-1">
                    Multiple Warehouses Found for Receipt #{pendingCartonReceipt}
                  </h3>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    This receipt number is registered in more than one China warehouse (each warehouse maintains its own receipt series). To display the correct tracking slip, please enter the total received cartons (CTN) printed on your China Warehouse Receipt.
                  </p>
                </div>
              </div>

              {cartonVerificationError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-medium flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{cartonVerificationError}</span>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!cartonInput.trim()) return;
                  const parsed = parseInt(cartonInput.trim(), 10);
                  if (isNaN(parsed) || parsed <= 0) {
                    setCartonVerificationError('Please enter a valid carton count.');
                    return;
                  }
                  performDirectSearch(pendingCartonReceipt, 'receipt', parsed);
                }}
                className="space-y-4 pt-1"
              >
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                    Total Cartons / Packages (CTN) on Warehouse Receipt:
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={cartonInput}
                    onChange={(e) => setCartonInput(e.target.value)}
                    placeholder="e.g. 50"
                    className="w-full px-4 py-3 text-sm font-mono font-bold rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500 bg-slate-50 focus:bg-white text-slate-900"
                    autoFocus
                  />
                </div>

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPendingCartonReceipt(null);
                      setCartonInput('');
                      setCartonVerificationError(null);
                    }}
                    className="px-4 py-2 text-xs font-bold text-slate-500 hover:text-slate-800"
                  >
                    Cancel Search
                  </button>
                  <button
                    type="submit"
                    disabled={!cartonInput.trim() || isLoading}
                    className="px-6 py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black rounded-xl shadow-md transition flex items-center space-x-2 disabled:opacity-50"
                  >
                    {isLoading ? (
                      <span>Verifying...</span>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Verify &amp; View Tracking Slip</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </section>
        )}

        {/* 5. Receipt & Container Search Results */}
        <div id="results-section" className="space-y-8">
          {/* Warehouse Received In Stock (Cargo in China Warehouse - Loading Plan Pending) */}
          {activeTab === 'receipt' && receiptResult?.warehouseReceipt && receiptShipmentsList.length === 0 && (
            <section className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6 animate-fadeIn">
              <div className="bg-gradient-to-r from-blue-50 via-sky-50 to-indigo-50 border-2 border-blue-200 p-6 rounded-3xl shadow-md space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-blue-100 pb-4">
                  <div className="flex items-center space-x-3">
                    <div className="p-3 bg-blue-600 text-white rounded-2xl shadow-sm">
                      <Package className="w-6 h-6" />
                    </div>
                    <div>
                      <span className="text-[11px] font-black uppercase tracking-wider text-blue-700 bg-blue-100 px-2.5 py-0.5 rounded-full">
                        Cargo Safely Received in China Warehouse
                      </span>
                      <h3 className="text-xl font-black text-slate-900 font-mono mt-1">
                        Receipt: {receiptResult.receipt}
                      </h3>
                    </div>
                  </div>

                  <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-black bg-blue-100 text-blue-900 border border-blue-300">
                    <Package className="w-3.5 h-3.5 text-blue-700" />
                    <span>Receipt in Warehouse</span>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 pt-2">
                  <div className="bg-white/80 p-3.5 rounded-2xl border border-blue-100">
                    <span className="text-[11px] font-bold text-slate-400 uppercase">Receiving Warehouse</span>
                    <div className="font-bold text-slate-900 text-sm mt-0.5 flex items-center space-x-1">
                      <MapPin className="w-3.5 h-3.5 text-blue-600" />
                      <span>{receiptResult.warehouseReceipt.warehouse || 'China Warehouse'}</span>
                    </div>
                  </div>

                  <div className="bg-white/80 p-3.5 rounded-2xl border border-blue-100">
                    <span className="text-[11px] font-bold text-slate-400 uppercase">Storage Status</span>
                    <div className="font-bold text-slate-900 text-sm mt-0.5">
                      {receiptResult.warehouseReceipt.stockstatus || 'Secure In-Stock'}
                    </div>
                  </div>

                  <div className="bg-white/80 p-3.5 rounded-2xl border border-blue-100">
                    <span className="text-[11px] font-bold text-slate-400 uppercase">Inward Quantity</span>
                    <div className="font-black text-blue-700 text-sm mt-0.5">
                      {receiptResult.warehouseReceipt.quantity} CTN / Packages
                    </div>
                  </div>

                  <div className="bg-white/80 p-3.5 rounded-2xl border border-blue-100">
                    <span className="text-[11px] font-bold text-slate-400 uppercase">Commodity</span>
                    <div className="font-bold text-slate-900 text-sm mt-0.5 truncate" title={translateToEnglish(receiptResult.warehouseReceipt.english || receiptResult.warehouseReceipt.commodity)}>
                      {translateToEnglish(receiptResult.warehouseReceipt.english || receiptResult.warehouseReceipt.commodity || 'General Cargo')}
                    </div>
                  </div>
                </div>

                <p className="text-xs text-slate-600 bg-white/60 p-3 rounded-xl border border-blue-100/50">
                  ℹ️ Your goods have been safely received and stored at our {receiptResult.warehouseReceipt.warehouse || 'China Warehouse'}. As soon as the container alias is assigned and cargo is loaded, the container details and delivery ETA will update here automatically.
                </p>
              </div>
            </section>
          )}

          {activeTab === 'receipt' && receiptShipmentsList.length > 0 && (
            <section className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6 animate-fadeIn">
              {/* Top Banner with Receipt Info & PDF Download */}
              <div className="bg-amber-500/10 border border-amber-300 p-3.5 sm:p-4 rounded-2xl flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 text-xs font-bold text-slate-900 shadow-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center space-x-1.5">
                    <FileText className="w-4 h-4 text-amber-600" />
                    <span>
                      Receipt Number: <strong className="font-mono text-sm text-slate-950">{receiptResult.receipt}</strong>
                    </span>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                      allDeliveredInReceipt
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        : remainingWarehouseCartons === 0
                        ? 'bg-blue-100 text-blue-800 border border-blue-300'
                        : 'bg-amber-100 text-amber-900 border border-amber-300'
                    }`}
                  >
                    {allDeliveredInReceipt
                      ? `Delivered (${distinctContainersCount} Containers)`
                      : remainingWarehouseCartons === 0
                      ? `Fully Loaded (${distinctContainersCount} Containers)`
                      : `Partially Loaded (${distinctContainersCount} Containers • ${remainingWarehouseCartons} CTN In WH)`}
                  </span>
                  {anyDeliveredInReceipt && receiptDeliveryDate && (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-600 text-white shadow-xs flex items-center space-x-1">
                      <CheckCircle2 className="w-3 h-3 text-white" />
                      <span>Delivered Date: {formatGlobalDate(receiptDeliveryDate)}</span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => downloadReceiptPDF(receiptResult.receipt, receiptShipmentsList)}
                    className="w-full sm:w-auto px-4 py-2 bg-slate-950 hover:bg-amber-500 hover:text-slate-950 text-white rounded-xl text-xs font-black transition flex items-center justify-center space-x-1.5 shadow-sm"
                  >
                    <Download className="w-3.5 h-3.5 text-amber-400" />
                    <span>Download / Print PDF Slip</span>
                  </button>
                  <span className="bg-amber-500 text-slate-950 px-3 py-1 rounded-full font-black text-center text-xs">
                    Found {receiptShipmentsList.length} cargo record(s)
                  </span>
                </div>
              </div>

              {/* 4 Summary Metric Cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-3.5">
                <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-400 mb-1 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">
                    <span>Total Inward</span>
                    <Package className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-blue-500" />
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-slate-900 font-mono">
                    {totalInwardCartons} <span className="text-xs font-semibold text-slate-400 font-sans">CTN</span>
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5 sm:mt-1">Received at China WH</div>
                </div>

                <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-400 mb-1 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">
                    <span>Loaded Quantity</span>
                    <Truck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-500" />
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-emerald-600 font-mono">
                    {totalLoadedCartons} <span className="text-xs font-semibold text-slate-400 font-sans">CTN</span>
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5 sm:mt-1 truncate">
                    {totalInwardCartons > 0 ? `${Math.round((totalLoadedCartons / totalInwardCartons) * 100)}% of shipment` : 'Allocated to containers'}
                  </div>
                </div>

                <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-400 mb-1 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">
                    <span>Warehouse Balance</span>
                    <Box className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-500" />
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-amber-600 font-mono">
                    {remainingWarehouseCartons} <span className="text-xs font-semibold text-slate-400 font-sans">CTN</span>
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5 sm:mt-1 truncate">
                    {remainingWarehouseCartons > 0 ? 'Remaining in China WH' : 'All Goods Dispatched'}
                  </div>
                </div>

                <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-400 mb-1 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">
                    <span>Containers</span>
                    <Layers className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-purple-500" />
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-purple-900 font-mono">
                    {distinctContainersCount} <span className="text-xs font-semibold text-slate-400 font-sans">{distinctContainersCount === 1 ? 'Container' : 'Containers'}</span>
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5 sm:mt-1">Carrying your goods</div>
                </div>
              </div>

              {/* CARD 1: FULL DETAILS OF RECEIVED GOODS */}
              <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="bg-slate-900 px-6 py-4 text-white flex items-center justify-between">
                  <div className="flex items-center space-x-2.5">
                    <Package className="w-5 h-5 text-amber-400" />
                    <div>
                      <h4 className="text-sm font-black uppercase tracking-wider">Full Details of Received Goods</h4>
                      <p className="text-[11px] text-slate-400">Verified Inward Cargo Profile from China Warehouse</p>
                    </div>
                  </div>
                  <span className="px-3 py-1 rounded-full text-[10px] font-black uppercase bg-slate-800 text-slate-300 border border-slate-700">
                    Party: {partyName}
                  </span>
                </div>

                <div className="p-6 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-xs">
                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Commodity / Item Name</span>
                    <div className="font-bold text-slate-900 text-sm leading-tight">
                      {commodityName}
                    </div>
                    {chineseCommodity && (
                      <div className="text-[11px] text-slate-400 mt-0.5">{chineseCommodity}</div>
                    )}
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Packaging &amp; Units</span>
                    <div className="font-black text-slate-900 text-sm">
                      {totalInwardCartons} CTN / {packagingType}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">Package Type: {packagingType}</div>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">China Receiving Warehouse</span>
                    <div className="font-bold text-slate-900 text-sm flex items-center space-x-1">
                      <MapPin className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>{warehouseLocation}</span>
                    </div>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Cargo Marks &amp; Measurements</span>
                    <div className="font-mono text-xs font-bold text-slate-900 truncate" title={marksSummary}>
                      {marksSummary}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {primaryGoods.weight ? `${primaryGoods.weight} KG` : 'N/A'} • {formatCBM(primaryGoods.volume)}
                    </div>
                  </div>
                </div>
              </div>

              {/* CARD 2: CONTAINER ALLOCATION & DELIVERY SCHEDULE */}
              {/* User rule: if container no. not avail in db, only show ETA */}
              <div className="bg-gradient-to-br from-slate-900 via-slate-950 to-slate-900 text-white rounded-3xl p-6 shadow-xl border border-slate-800 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-2xl bg-amber-500 text-slate-950 flex items-center justify-center shadow-md">
                      <Truck className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-base font-black uppercase tracking-wider text-white">
                        Delivery Schedule &amp; Container Breakdown
                      </h4>
                      <p className="text-xs text-slate-400">
                        {distinctContainersCount > 0
                          ? `Goods allocated across ${distinctContainersCount} container${distinctContainersCount === 1 ? '' : 's'}:`
                          : 'Cargo safely in transit. Estimated delivery arrival schedule:'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center space-x-2">
                    <span className="px-3 py-1 rounded-full text-xs font-black bg-slate-800 text-amber-400 border border-slate-700">
                      Total Loaded: {totalLoadedCartons} CTN
                    </span>
                    {remainingWarehouseCartons > 0 && (
                      <span className="px-3 py-1 rounded-full text-xs font-black bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        {remainingWarehouseCartons} CTN Remaining in WH
                      </span>
                    )}
                  </div>
                </div>

                {/* Per-Container Breakdown Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {containerBreakdown.map((item, cIdx) => {
                    const percent = totalInwardCartons > 0 ? Math.round((item.quantity / totalInwardCartons) * 100) : 100;
                    return (
                      <div
                        key={cIdx}
                        className="bg-slate-800/80 backdrop-blur-md rounded-2xl p-5 border border-slate-700 shadow-lg flex flex-col justify-between space-y-4 hover:border-amber-500 transition group"
                      >
                        {/* Container Header (Only show container no if available in DB) */}
                        <div className="flex items-center justify-between">
                          <div className="flex items-center space-x-2">
                            <span className="w-7 h-7 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400 font-mono font-black text-xs flex items-center justify-center">
                              #{cIdx + 1}
                            </span>
                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                                {item.hasContainer ? 'Internal Container' : 'Schedule Status'}
                              </span>
                              <span className="font-mono font-black text-base text-white tracking-wide">
                                {item.hasContainer ? <SundayKiteCodeBadge code={item.container} /> : 'In Transit (ETA Confirmed)'}
                              </span>
                            </div>
                          </div>

                          <span
                            className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider inline-flex items-center space-x-1 ${
                              item.isDelivered
                                ? 'bg-emerald-950 text-emerald-300 border border-emerald-500/50'
                                : 'bg-slate-800 text-amber-300 border border-slate-700'
                            }`}
                          >
                            {item.isDelivered ? (
                              <>
                                <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                <span>Delivered</span>
                              </>
                            ) : (
                              <span>In Transit</span>
                            )}
                          </span>
                        </div>

                        {/* Quantity Loaded */}
                        <div className="bg-slate-900/90 p-3.5 rounded-xl border border-slate-800 space-y-2">
                          <div className="flex justify-between items-center text-xs">
                            <span className="text-slate-400 font-semibold">Quantity:</span>
                            <span className="font-mono font-black text-sm text-amber-300">
                              {item.quantity} CTN <span className="text-[11px] text-slate-400 font-normal">({percent}%)</span>
                            </span>
                          </div>

                          {/* Progress bar visual */}
                          <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                            <div
                              className="bg-gradient-to-r from-amber-600 to-amber-400 h-2 rounded-full transition-all duration-500"
                              style={{ width: `${Math.min(percent, 100)}%` }}
                            ></div>
                          </div>

                          <div className="flex justify-between items-center text-[10px] text-slate-400 pt-1">
                            <span>Share of Total Cargo</span>
                            <span className="font-bold text-slate-300">{item.quantity} of {totalInwardCartons} Cartons</span>
                          </div>
                        </div>

                        {/* ETA & Delivery Date Section - ALWAYS SHOWN */}
                        <div
                          className={`p-3 rounded-xl border space-y-2 ${
                            item.isDelivered
                              ? 'bg-slate-900/90 border-emerald-600/40'
                              : 'bg-amber-950/30 border-amber-900/40'
                          }`}
                        >
                          {item.isDelivered ? (
                            <div className="space-y-2">
                              <div className="grid grid-cols-2 gap-2">
                                <div className="p-2 rounded-lg bg-slate-800/80 border border-slate-700/60">
                                  <div className="flex items-center space-x-1 text-amber-300 text-[10px] font-bold uppercase">
                                    <Clock className="w-3 h-3 text-amber-400 shrink-0" />
                                    <span>Expected ETA</span>
                                  </div>
                                  <div className="text-xs font-black font-mono text-white mt-0.5 truncate">
                                    {formatGlobalDate(item.eta) || item.dateOfDelivery || 'Pending'}
                                  </div>
                                </div>

                                <div className="p-2 rounded-lg bg-emerald-950/60 border border-emerald-500/40">
                                  <div className="flex items-center space-x-1 text-emerald-300 text-[10px] font-bold uppercase">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                                    <span>Delivered Date</span>
                                  </div>
                                  <div className="text-xs font-black font-mono text-emerald-300 mt-0.5 truncate">
                                    {formatGlobalDate(item.deliveryDate || item.dateOfDelivery)}
                                  </div>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <div className="flex items-center space-x-1.5 text-amber-400 text-[10px] font-bold uppercase">
                                <Clock className="w-3.5 h-3.5 text-amber-400" />
                                <span>Estimated Arrival Date (ETA)</span>
                              </div>
                              <div className="text-xl font-black font-mono text-white">
                                {formatGlobalDate(item.eta) || item.dateOfDelivery || 'Pending'}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                Live tracked arrival schedule with customs turnaround.
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* CARD 3: CARGO MANIFEST LINE ITEMS */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-black uppercase tracking-wider text-slate-900 flex items-center space-x-2">
                    <FileText className="w-4 h-4 text-amber-500" />
                    <span>Cargo Item Manifest Breakdown ({receiptShipmentsList.length} items)</span>
                  </h4>
                </div>

                {receiptShipmentsList.map((item: any, idx: number) => {
                  const isItemDelivered = Boolean(
                    item.isDelivered ||
                    item.deliveryDate ||
                    (item.status && item.status.toLowerCase().includes('deliver'))
                  );
                  const effectiveDelivDate = item.deliveryDate || (isItemDelivered ? item.dateOfDelivery : '');
                  const hasItemContainer = Boolean(
                    item.container &&
                    item.container !== '-' &&
                    !item.container.toLowerCase().includes('pending') &&
                    !item.container.toLowerCase().includes('warehouse') &&
                    !item.container.toLowerCase().includes('not loaded')
                  );

                  return (
                    <div
                      key={item.id || idx}
                      className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-sm hover:shadow-md transition space-y-4"
                    >
                      <div className="bg-slate-900 px-6 py-4 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center space-x-3">
                          <span className="w-8 h-8 rounded-xl bg-amber-500 text-slate-950 font-black text-xs flex items-center justify-center">
                            #{idx + 1}
                          </span>
                          <div>
                            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                              Receipt #{item.receipt}
                            </span>
                            <h5 className="font-black text-base text-white">
                              {translateToEnglish(item.english || item.commodity || 'General Cargo')}
                            </h5>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {hasItemContainer && (
                            <span className="px-3 py-1 rounded-full text-xs font-mono font-bold bg-slate-800 text-amber-400 border border-slate-700">
                              Container: <SundayKiteCodeBadge code={item.container} />
                            </span>
                          )}

                          {isItemDelivered ? (
                            <div className="flex items-center space-x-2 text-white px-3.5 py-1.5 rounded-xl border shadow-sm bg-emerald-950 border-emerald-500/50">
                              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                              <div>
                                <span className="text-[9px] uppercase font-bold text-emerald-300 block">
                                  Delivered Date
                                </span>
                                <span className="text-xs font-black font-mono text-emerald-200 block">
                                  {formatGlobalDate(effectiveDelivDate)}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center space-x-2 text-white px-3.5 py-1.5 rounded-xl border shadow-sm bg-amber-950 border-amber-500/50">
                              <Clock className="w-4 h-4 text-amber-400 shrink-0" />
                              <div>
                                <span className="text-[9px] uppercase font-bold text-amber-300 block">
                                  ETA Date
                                </span>
                                <span className="text-xs font-black font-mono text-amber-200 block">
                                  {formatGlobalDate(item.eta) || item.dateOfDelivery || 'Pending'}
                                </span>
                              </div>
                            </div>
                          )}

                          <button
                            onClick={() => downloadReceiptPDF(item.receipt, [item])}
                            className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-xl transition border border-slate-700 shrink-0"
                            title="Download PDF slip for this item"
                          >
                            <Printer className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Cargo Item Key Metrics */}
                      <div className="px-6 grid grid-cols-2 sm:grid-cols-4 gap-4">
                        <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                          <span className="text-[11px] font-bold text-slate-400 uppercase">Loaded Quantity</span>
                          <p className="font-mono font-black text-lg text-slate-900 mt-0.5">
                            {item.quantity || item.cartons || '0'}{' '}
                            <span className="text-xs font-medium text-slate-500">CTN</span>
                          </p>
                        </div>

                        <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                          <span className="text-[11px] font-bold text-slate-400 uppercase">Gross Weight</span>
                          <p className="font-mono font-black text-lg text-slate-900 mt-0.5">
                            {item.weight && item.weight !== 'N/A' ? `${item.weight} KG` : 'N/A'}
                          </p>
                        </div>

                        <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                          <span className="text-[11px] font-bold text-slate-400 uppercase">Volume (CBM)</span>
                          <p className="font-mono font-black text-lg text-slate-900 mt-0.5">
                            {formatCBM(item.volume)}
                          </p>
                        </div>

                        <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                          <span className="text-[11px] font-bold text-slate-400 uppercase">Packaging</span>
                          <p className="font-bold text-xs text-slate-800 mt-1 uppercase truncate">
                            {item.packaging || 'Cartons / CTN'}
                          </p>
                        </div>
                      </div>

                      {/* Line Item Detailed Specs */}
                      <div className="px-6 pb-6">
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 text-xs space-y-2">
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div>
                              <span className="text-slate-400 font-semibold block">Commodity Description:</span>
                              <strong className="text-slate-800 text-sm">{translateToEnglish(item.english || item.commodity || 'General Cargo')}</strong>
                            </div>
                            <div>
                              <span className="text-slate-400 font-semibold block">Shipping Marks:</span>
                              <span className="font-mono text-slate-800 font-bold">
                                {[item.mainMarka ? `M:${item.mainMarka}` : '', item.subMarka && item.subMarka !== '??' ? `S:${item.subMarka}` : '']
                                  .filter(Boolean)
                                  .join(' | ') || 'N/A'}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 font-semibold block">Origin Warehouse:</span>
                              <span className="text-slate-800 font-medium">{item.warehouse || 'China Warehouse'}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 6. Container Search Results (CONTAINER ALIAS, DATE OF DELIVERY) */}
          {activeTab === 'container' && containerResult && (() => {
            const isDelivered = Boolean(
              containerResult.isDelivered ||
              containerResult.deliveryDate ||
              (containerResult.status && containerResult.status.toLowerCase().includes('deliver'))
            );
            const deliveryDateVal = containerResult.deliveryDate || (isDelivered ? containerResult.dateOfDelivery : '');

            return (
              <section className="max-w-md mx-auto px-4 sm:px-6 space-y-4">
                <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden p-6 sm:p-8 space-y-6 text-center animate-fadeIn">
                  <div className="space-y-2">
                    <span className="text-xs uppercase font-bold text-slate-500 tracking-wider">Container No.</span>
                    <div className="text-3xl font-black font-mono text-slate-950">
                      <SundayKiteCodeBadge code={containerResult.container} />
                    </div>
                    {isDelivered && (
                      <div className="pt-1">
                        <span className="inline-flex items-center space-x-1.5 px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider bg-emerald-100 text-emerald-800 border border-emerald-300 shadow-xs">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          <span>Container Delivered</span>
                        </span>
                      </div>
                    )}
                  </div>

                  {isDelivered ? (
                    <div className="p-6 rounded-2xl bg-slate-900 text-white space-y-3 border border-emerald-500/40">
                      <span className="text-xs font-bold uppercase tracking-widest text-emerald-400 flex items-center justify-center space-x-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        <span>Delivered Date</span>
                      </span>
                      <div className="text-3xl sm:text-4xl font-black font-mono text-emerald-300">
                        {formatGlobalDate(deliveryDateVal)}
                      </div>

                      <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-center gap-2">
                        {(containerResult.eta || containerResult.dateOfDelivery) && (
                          <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700">
                            <Clock className="w-3.5 h-3.5 text-amber-400" />
                            <span>Expected ETA: <strong className="font-mono text-white">{formatGlobalDate(containerResult.eta) || containerResult.dateOfDelivery}</strong></span>
                          </span>
                        )}
                      </div>

                      <p className="text-[11px] text-emerald-300/80">
                        Container {containerResult.container} has been safely delivered.
                      </p>
                    </div>
                  ) : (
                    <div className="p-6 rounded-2xl bg-slate-900 text-white space-y-4 border border-slate-800">
                      <div className="space-y-2">
                        <span className="text-xs font-bold uppercase tracking-widest text-slate-400 flex items-center justify-center space-x-1.5">
                          <Clock className="w-4 h-4 text-amber-400" />
                          <span>Expected Arrival Date (ETA)</span>
                        </span>
                        <div className="text-3xl sm:text-4xl font-black font-mono text-amber-300">
                          {formatGlobalDate(containerResult.eta) || containerResult.dateOfDelivery || 'Pending'}
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-400">
                        Estimated arrival date for container {containerResult.container}.
                      </p>

                      <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-center gap-2">
                        {/* Direct US International Logistics Tracker Button */}
                        <button
                          type="button"
                          onClick={() => {
                            const el = document.getElementById('ebusiness-widget');
                            if (el) el.scrollIntoView({ behavior: 'smooth' });
                          }}
                          className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 transition group shadow-sm cursor-pointer"
                          title="Track on US International Logistics"
                        >
                          <Ship className="w-3.5 h-3.5" />
                          <span>Track US International Logistics</span>
                        </button>

                        {containerResult.shippingLine && (
                          <a
                            href={getCarrierTrackingUrl(containerResult.shippingLine, containerResult.containerNumber)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold bg-blue-900/50 hover:bg-blue-800 text-blue-200 border border-blue-700/60 transition group shadow-sm"
                            title={`Click to open official ${containerResult.shippingLine} carrier tracking website`}
                          >
                            <span>Carrier ({containerResult.shippingLine})</span>
                            <ExternalLink className="w-3.5 h-3.5 text-blue-400 group-hover:translate-x-0.5 transition-transform" />
                          </a>
                        )}
                        {containerResult.containerNumber && (
                          <a
                            href={getLdbRailwayTrackingUrl(containerResult.containerNumber)}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              if (containerResult.containerNumber && navigator.clipboard) {
                                navigator.clipboard.writeText(containerResult.containerNumber);
                              }
                            }}
                            className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold bg-emerald-950/70 hover:bg-emerald-900 text-emerald-200 border border-emerald-700/60 transition group shadow-sm"
                            title="Track container on Indian Railway Logistics Data Bank (ldb.co.in) - Copies container no to clipboard & opens LDB"
                          >
                            <span>🚆 Indian Railway (LDB)</span>
                            <ExternalLink className="w-3.5 h-3.5 text-emerald-400 group-hover:translate-x-0.5 transition-transform" />
                          </a>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            );
          })()}
        </div>

        {/* 7. Image-Rich Core Services Section (MSC Standard Logistics Offerings with Real Photography) */}
        <section id="services" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 space-y-12">
          <div className="text-center space-y-3">
            <div className="inline-flex items-center space-x-2 px-3.5 py-1.5 rounded-full bg-amber-500/10 text-amber-700 border border-amber-300 text-xs font-bold uppercase tracking-wider">
              <Anchor className="w-3.5 h-3.5 text-amber-600" />
              <span>Enterprise Maritime &amp; Freight Solutions</span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-black text-slate-950 tracking-tight">
              Our Specialized Maritime &amp; Freight Services
            </h2>
            <p className="text-slate-600 max-w-2xl mx-auto text-sm leading-relaxed">
              End-to-end international logistics solutions engineered for dependable transit from premier Chinese manufacturing hubs to Indian seaports, ICDs, and final doorsteps.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-7">
            {/* Service Card 1: Sea Freight */}
            <div className="bg-white rounded-3xl border border-slate-200/90 overflow-hidden shadow-sm hover:shadow-2xl transition-all duration-300 flex flex-col group hover:-translate-y-1">
              <div className="h-52 overflow-hidden bg-slate-950 relative">
                <img
                  src="/images/ocean-freight.jpg"
                  alt="Ocean Freight Container Vessel"
                  className="w-full h-full object-cover group-hover:scale-110 transition duration-700 brightness-95 group-hover:brightness-100"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/25 to-transparent" />
                <div className="absolute top-3 left-3 flex items-center gap-1.5">
                  <span className="text-[10px] font-black uppercase text-white bg-slate-950/75 backdrop-blur-md px-2.5 py-1 rounded-full border border-white/20 shadow-sm">
                    海运专线
                  </span>
                  <span className="text-[10px] font-bold text-amber-300 bg-amber-950/80 backdrop-blur-md px-2 py-1 rounded-full border border-amber-500/30">
                    FCL / LCL
                  </span>
                </div>
                <div className="absolute bottom-3 left-3 right-3 text-white">
                  <p className="text-[11px] font-medium text-slate-300 flex items-center gap-1">
                    <Ship className="w-3 h-3 text-amber-400" /> Major Carriers: MSC • Maersk • COSCO
                  </p>
                </div>
              </div>
              <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
                <div className="space-y-2">
                  <h3 className="font-extrabold text-lg text-slate-900 group-hover:text-amber-600 transition">
                    Ocean Freight Forwarding
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Dependable FCL, LCL groupage, and special equipment bookings with tier-1 ocean alliances. Scheduled departures from Ningbo, Shanghai, Shenzhen, and Qingdao to Nhava Sheva &amp; Mundra.
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-amber-600 group-hover:text-amber-700">
                  <span className="flex items-center gap-1">
                    <Compass className="w-3.5 h-3.5" /> Ocean Route
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </div>

            {/* Service Card 2: Air Freight */}
            <div className="bg-white rounded-3xl border border-slate-200/90 overflow-hidden shadow-sm hover:shadow-2xl transition-all duration-300 flex flex-col group hover:-translate-y-1">
              <div className="h-52 overflow-hidden bg-slate-950 relative">
                <img
                  src="/images/air-freight.jpg"
                  alt="Air Cargo Freight Aircraft"
                  className="w-full h-full object-cover group-hover:scale-110 transition duration-700 brightness-95 group-hover:brightness-100"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/25 to-transparent" />
                <div className="absolute top-3 left-3 flex items-center gap-1.5">
                  <span className="text-[10px] font-black uppercase text-white bg-slate-950/75 backdrop-blur-md px-2.5 py-1 rounded-full border border-white/20 shadow-sm">
                    空运专线
                  </span>
                  <span className="text-[10px] font-bold text-blue-300 bg-blue-950/80 backdrop-blur-md px-2 py-1 rounded-full border border-blue-500/30">
                    3-5 Days
                  </span>
                </div>
                <div className="absolute bottom-3 left-3 right-3 text-white">
                  <p className="text-[11px] font-medium text-slate-300 flex items-center gap-1">
                    <Plane className="w-3 h-3 text-sky-400" /> Daily Flights to DEL &amp; BOM
                  </p>
                </div>
              </div>
              <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
                <div className="space-y-2">
                  <h3 className="font-extrabold text-lg text-slate-900 group-hover:text-amber-600 transition">
                    Air Freight Express
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Time-critical express air freight from Guangzhou (CAN), Shenzhen (SZX), Shanghai (PVG), and Hong Kong (HKG) directly to Delhi and Mumbai with priority customs clearance.
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-amber-600 group-hover:text-amber-700">
                  <span className="flex items-center gap-1">
                    <Plane className="w-3.5 h-3.5" /> Express Cargo
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </div>

            {/* Service Card 3: China Sourcing */}
            <div className="bg-white rounded-3xl border border-slate-200/90 overflow-hidden shadow-sm hover:shadow-2xl transition-all duration-300 flex flex-col group hover:-translate-y-1">
              <div className="h-52 overflow-hidden bg-slate-950 relative">
                <img
                  src="/images/china-sourcing.jpg"
                  alt="China Factory Sourcing and Quality Inspection"
                  className="w-full h-full object-cover group-hover:scale-110 transition duration-700 brightness-95 group-hover:brightness-100"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/25 to-transparent" />
                <div className="absolute top-3 left-3 flex items-center gap-1.5">
                  <span className="text-[10px] font-black uppercase text-white bg-slate-950/75 backdrop-blur-md px-2.5 py-1 rounded-full border border-white/20 shadow-sm">
                    中国直采
                  </span>
                  <span className="text-[10px] font-bold text-indigo-300 bg-indigo-950/80 backdrop-blur-md px-2 py-1 rounded-full border border-indigo-500/30">
                    Verified
                  </span>
                </div>
                <div className="absolute bottom-3 left-3 right-3 text-white">
                  <p className="text-[11px] font-medium text-slate-300 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3 text-emerald-400" /> On-Site Factory Audits
                  </p>
                </div>
              </div>
              <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
                <div className="space-y-2">
                  <h3 className="font-extrabold text-lg text-slate-900 group-hover:text-amber-600 transition">
                    Direct China Sourcing
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Bilingual on-the-ground agents in Yiwu, Ningbo, and Guangzhou. Factory authenticity checks, sample testing, price negotiations, supplier contracts, and pre-shipment quality control.
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-amber-600 group-hover:text-amber-700">
                  <span className="flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5" /> Sourcing Hub
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </div>

            {/* Service Card 4: Customs & Warehousing */}
            <div className="bg-white rounded-3xl border border-slate-200/90 overflow-hidden shadow-sm hover:shadow-2xl transition-all duration-300 flex flex-col group hover:-translate-y-1">
              <div className="h-52 overflow-hidden bg-slate-950 relative">
                <img
                  src="/images/customs-warehouse.jpg"
                  alt="Modern Logistics Warehouse and Customs Clearing"
                  className="w-full h-full object-cover group-hover:scale-110 transition duration-700 brightness-95 group-hover:brightness-100"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/25 to-transparent" />
                <div className="absolute top-3 left-3 flex items-center gap-1.5">
                  <span className="text-[10px] font-black uppercase text-white bg-slate-950/75 backdrop-blur-md px-2.5 py-1 rounded-full border border-white/20 shadow-sm">
                    双清包税
                  </span>
                  <span className="text-[10px] font-bold text-emerald-300 bg-emerald-950/80 backdrop-blur-md px-2 py-1 rounded-full border border-emerald-500/30">
                    DDP / DDU
                  </span>
                </div>
                <div className="absolute bottom-3 left-3 right-3 text-white">
                  <p className="text-[11px] font-medium text-slate-300 flex items-center gap-1">
                    <Boxes className="w-3 h-3 text-amber-400" /> China &amp; India Warehouses
                  </p>
                </div>
              </div>
              <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
                <div className="space-y-2">
                  <h3 className="font-extrabold text-lg text-slate-900 group-hover:text-amber-600 transition">
                    Customs &amp; Warehousing
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Hassle-free customs clearance, ICEGATE filing, duty assessment, and secure palletized warehousing in Yiwu/Ningbo as well as North &amp; Western India distribution centers.
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-amber-600 group-hover:text-amber-700">
                  <span className="flex items-center gap-1">
                    <Warehouse className="w-3.5 h-3.5" /> Warehousing
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 8. China-India Trade Route Graphic Section */}
        <section className="bg-slate-950 text-white py-16 px-4 sm:px-6 lg:px-8 border-t border-b border-slate-800">
          <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-5 space-y-6">
              <span className="text-xs font-bold uppercase text-amber-400 tracking-wider">Exclusive Supply Chain</span>
              <h2 className="text-3xl font-black tracking-tight text-white leading-tight">
                Seamless Trade Connectivity Between China &amp; India
              </h2>
              <p className="text-slate-300 text-sm leading-relaxed">
                We manage the entire transit pipeline—from supplier pickups in Ningbo, Yiwu, Guangzhou, and Shenzhen to final clearance and delivery in India.
              </p>
              <div className="space-y-3 text-xs font-semibold text-slate-200">
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Direct Factory Pickups &amp; Packing Inspections</span>
                </div>
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Direct Delivery ETA Tracking Without Buffer Delays</span>
                </div>
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Confidential Masked Container Tracking for Clients</span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7">
              <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 shadow-2xl">
                <img
                  src="/images/china-india-route.svg"
                  alt="China to India Freight Route Map"
                  className="w-full h-auto rounded-2xl object-cover"
                />
              </div>
            </div>
          </div>
        </section>

        {/* 9. Customer Reviews Section */}
        <section id="reviews" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-8">
          <div className="text-center space-y-3">
            <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold uppercase tracking-wider">
              <span>Client Testimonials</span>
            </div>
            <h2 className="text-2xl sm:text-4xl font-black text-slate-900 tracking-tight">
              Trusted By Importers Across India
            </h2>
            <p className="text-slate-600 max-w-2xl mx-auto text-sm">
              See what our logistics clients say about our China to India shipping and real-time tracking services.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {/* Review 1 */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4 relative flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex text-amber-400 space-x-1">
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                </div>
                <p className="text-xs text-slate-700 italic leading-relaxed">
                  "I have been using US International Logistics for my business shipments, and they never disappoint. Their customs clearance support and efficient delivery between China and India make international shipping stress-free!"
                </p>
              </div>
              <div className="pt-4 border-t border-slate-100 flex items-center space-x-3">
                <div className="w-10 h-10 bg-amber-500 text-slate-950 rounded-full flex items-center justify-center font-bold text-sm">
                  RS
                </div>
                <div>
                  <h4 className="font-bold text-sm text-slate-900">Ratnesh Sharma</h4>
                  <p className="text-[11px] text-slate-500 font-semibold">Dispatcher / Importer</p>
                </div>
              </div>
            </div>

            {/* Review 2 */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4 relative flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex text-amber-400 space-x-1">
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                </div>
                <p className="text-xs text-slate-700 italic leading-relaxed">
                  "The delivery was incredibly fast and efficient! My shipment arrived earlier than expected, and the receipt tracking updates kept us informed every day. Highly recommended!"
                </p>
              </div>
              <div className="pt-4 border-t border-slate-100 flex items-center space-x-3">
                <div className="w-10 h-10 bg-slate-900 text-white rounded-full flex items-center justify-center font-bold text-sm">
                  AN
                </div>
                <div>
                  <h4 className="font-bold text-sm text-slate-900">Ankush Nagar</h4>
                  <p className="text-[11px] text-slate-500 font-semibold">Logistics Supervisor</p>
                </div>
              </div>
            </div>

            {/* Review 3 */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4 relative flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex text-amber-400 space-x-1">
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                  <Star className="w-4 h-4 fill-amber-400" />
                </div>
                <p className="text-xs text-slate-700 italic leading-relaxed">
                  "US International Logistics exceeded my expectations! Cargo from Guangzhou reached Delhi smoothly. Tracking updates were accurate and reliable throughout the journey."
                </p>
              </div>
              <div className="pt-4 border-t border-slate-100 flex items-center space-x-3">
                <div className="w-10 h-10 bg-amber-500 text-slate-950 rounded-full flex items-center justify-center font-bold text-sm">
                  RY
                </div>
                <div>
                  <h4 className="font-bold text-sm text-slate-900">Rahul Yadav</h4>
                  <p className="text-[11px] text-slate-500 font-semibold">Cargo Handler</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 10. FAQ Accordion Section */}
        <section id="faq" className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
          <div className="text-center space-y-3">
            <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
              Frequently Asked Questions
            </h2>
            <p className="text-slate-600 text-xs sm:text-sm">
              Answers to common queries regarding tracking, sailing schedules, and freight quotations.
            </p>
          </div>

          <div className="space-y-4">
            {faqs.map((faq, index) => (
              <div key={index} className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <button
                  onClick={() => setOpenFaqIndex(openFaqIndex === index ? null : index)}
                  className="w-full p-5 text-left font-bold text-sm text-slate-900 flex items-center justify-between hover:bg-slate-50 transition"
                >
                  <span>{faq.q}</span>
                  {openFaqIndex === index ? (
                    <ChevronUp className="w-5 h-5 text-amber-600" />
                  ) : (
                    <ChevronDown className="w-5 h-5 text-slate-400" />
                  )}
                </button>
                {openFaqIndex === index && (
                  <div className="p-5 pt-0 text-xs text-slate-600 leading-relaxed border-t border-slate-100 bg-slate-50/50">
                    {faq.a}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </main>

      {/* 11. Footer (MSC-Inspired Maritime Footer) */}
      <footer className="bg-slate-950 text-slate-400 py-12 px-4 sm:px-6 lg:px-8 border-t border-slate-900 text-xs">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-4 gap-8 mb-8">
          <div className="space-y-3 md:col-span-1">
            <div className="flex items-center space-x-2 text-white font-bold text-lg">
              <Ship className="w-5 h-5 text-amber-500" />
              <span>US INTERNATIONAL LOGISTICS</span>
            </div>
            <p className="text-slate-400 leading-relaxed">
              Specialized logistics partner for seamless ocean freight forwarding, sailing schedules, sourcing, and cargo tracking between China and India.
            </p>
          </div>

          <div className="space-y-2">
            <h4 className="font-bold text-white uppercase tracking-wider text-xs">Contact Details</h4>
            <p className="flex items-center space-x-2">
              <Phone className="w-3.5 h-3.5 text-amber-500" />
              <span>Phone: +91 9355456060</span>
            </p>
            <p className="flex items-center space-x-2">
              <Mail className="w-3.5 h-3.5 text-amber-500" />
              <span>Mail: info@usinternationallogistics.com</span>
            </p>
            <p className="flex items-start space-x-2">
              <MapPin className="w-3.5 h-3.5 text-amber-500 flex-shrink-0 mt-0.5" />
              <span>Address: Sector-7, Near Rohini West Metro Station, New Delhi 110085</span>
            </p>
          </div>

          <div className="space-y-2">
            <h4 className="font-bold text-white uppercase tracking-wider text-xs">eBusiness Tools</h4>
            <ul className="space-y-1">
              <li>
                <button onClick={() => { setHeroWidgetTab('track'); document.getElementById('ebusiness-widget')?.scrollIntoView({ behavior: 'smooth' }); }} className="hover:text-amber-400 transition text-left">
                  Track a Shipment
                </button>
              </li>
              <li>
                <button onClick={() => { setHeroWidgetTab('quote'); document.getElementById('ebusiness-widget')?.scrollIntoView({ behavior: 'smooth' }); }} className="hover:text-amber-400 transition text-left">
                  Instant Freight Quote Calculator
                </button>
              </li>
              <li>
                <button onClick={() => { setHeroWidgetTab('book'); document.getElementById('ebusiness-widget')?.scrollIntoView({ behavior: 'smooth' }); }} className="hover:text-amber-400 transition text-left">
                  Book a Cargo Shipment
                </button>
              </li>
            </ul>
          </div>

          <div className="space-y-2">
            <h4 className="font-bold text-white uppercase tracking-wider text-xs">Official Carrier Portals</h4>
            <ul className="space-y-1">
              <li>
                <a href="https://www.msc.com/" target="_blank" rel="noopener noreferrer" className="hover:text-amber-400 transition flex items-center space-x-1">
                  <span>MSC Mediterranean Shipping (msc.com)</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </li>
              <li>
                <a href="https://www.msc.com/en/track-a-shipment" target="_blank" rel="noopener noreferrer" className="hover:text-amber-400 transition flex items-center space-x-1">
                  <span>MSC Track a Shipment</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </li>
              <li>
                <a href="https://ldb.co.in/ldb/containersearch" target="_blank" rel="noopener noreferrer" className="hover:text-amber-400 transition flex items-center space-x-1">
                  <span>Indian Railway LDB Tracking</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </li>
              <li>
                <Link href="/admin/login" className="hover:text-amber-400 transition">
                  Staff &amp; Admin Sign In
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="max-w-7xl mx-auto border-t border-slate-900 pt-6 flex flex-col sm:flex-row items-center justify-between text-slate-500 gap-2">
          <p>© {new Date().getFullYear()} US International Logistics. All rights reserved.</p>
          <p>Global ocean carrier tracking powered by live API connectivity.</p>
        </div>
      </footer>

      {/* 24/7 AI Cargo Customer Support Chatbot (NVIDIA Nemotron powered) */}
      <PublicCargoChatBot
        receipts={receiptShipmentsList}
        trackingName={receiptShipmentsList[0]?.party || undefined}
        isPublicSite={true}
        allowDismiss={true}
      />
    </div>
  );
}
