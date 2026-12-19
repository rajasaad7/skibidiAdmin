'use client';

import React, { useEffect, useState, useRef } from 'react';
import { Trash2, RefreshCw, Edit3, Search, User, Crown, Users, ChevronLeft, ChevronRight, Download, CheckCircle, XCircle, AlertCircle, AlertTriangle, X, Edit, Sparkles, ChevronDown, Upload, Minimize2, Maximize2, Square } from 'lucide-react';
import { prohibitedNicheLabel } from '@/lib/prohibited-niches';
import OfferingModal from '@/components/OfferingModal';
import type { OfferingEditHistoryEntry } from '@/components/OfferingChangeHistory';
import DomainEditModal from '@/components/DomainEditModal';

interface PublisherOffering {
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
  domainType?: string;
  publisherId?: string;
  publisherName?: string | null;
  publisherEmail?: string | null;
  guestPostEnabled?: boolean;
  linkInsertionEnabled?: boolean;
  guestPostPrice?: number;
  linkInsertionPrice?: number;
  contentWritingPrice?: number;
  contentWritingEnabled?: boolean;
  contentWritingIncluded?: boolean;
  turnaroundTimeDays?: number;
  maxOutboundLinks?: number;
  allowedLinkTypes?: string[];
  prohibitedNiches?: string[];
  contentRequirements?: string;
  examplePosts?: string | null;
  adminApproved?: boolean | null;
  adminRejectionReason?: string;
  editHistory?: OfferingEditHistoryEntry[];
}

interface Domain {
  _id: string;
  domainName: string;
  url: string;
  userId: string;
  categoryId: string | null;
  description: string | null;
  language: string;
  country: string;
  domainRating: number;
  domainAuthority: number;
  pageAuthority: number;
  trustFlow: number;
  citationFlow: number;
  organicTraffic: number;
  referringDomains: number;
  spamScore: number;
  verificationStatus: string;
  isActive: boolean;
  isFeatured: boolean;
  domainType: string;
  createdAt: string;
  prohibitedNiche?: string | null;
  prohibitedNicheReason?: string | null;
  prohibitedNicheSource?: string | null;
  prohibitedNicheDetectedAt?: string | null;
  publisherOfferings: PublisherOffering[];
  totalOfferings: number;
  pendingOfferings: number;
  verifiedOfferings: number;
  rejectedOfferings: number;
  domain_categories?: { name: string } | null;
  editHistory?: {
    changes: string[];
    timestamp: string;
    publisherId: string;
  };
}

export default function DomainsPage() {
  const [domains, setDomains] = useState<Domain[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 0 });
  const [stats, setStats] = useState({ total: 0, pending: 0, rejected: 0, domainsWithOwner: 0, domainsWithReseller: 0, uncategorized: 0, updateRequests: 0, prohibited: 0 });
  const [showUncategorized, setShowUncategorized] = useState(false);
  const [editingSEO, setEditingSEO] = useState<string | null>(null);
  const [seoMetrics, setSeoMetrics] = useState({ domainRating: '', domainAuthority: '', spamScore: '', organicTraffic: '' });
  const [viewingOffering, setViewingOffering] = useState<{ domain: Domain; offering: PublisherOffering; index: number } | null>(null);
  const [selectedDomains, setSelectedDomains] = useState<Set<string>>(new Set());
  const [uploadingCSV, setUploadingCSV] = useState(false);
  const [syncingFromSheet, setSyncingFromSheet] = useState(false);
  const [uploadingUpdateStats, setUploadingUpdateStats] = useState(false);
  const [syncingUpdateStatsFromSheet, setSyncingUpdateStatsFromSheet] = useState(false);
  // Header dropdowns: "Pending Offerings" (approve/reject sweeps) and "Google Sheets" (N/A + Update Stats sync)
  const [showPendingDropdown, setShowPendingDropdown] = useState(false);
  const [showSheetsDropdown, setShowSheetsDropdown] = useState(false);
  const [approvingTrafficOfferings, setApprovingTrafficOfferings] = useState(false);
  const [approveProgress, setApproveProgress] = useState<{
    phase: string;
    scanned: number;
    approved: number;
    total: number;
  } | null>(null);
  // Bulk reject sweeps from the Pending Offerings menu (0 traffic / prohibited niche).
  // Only one runs at a time; `kind` tells the trigger button which one is busy.
  const [rejectSweep, setRejectSweep] = useState<{
    kind: 'noTraffic' | 'prohibited';
    phase: string;
    scanned: number;
    rejected: number;
    total: number;
  } | null>(null);
  const rejectingPendingOfferings = rejectSweep !== null;
  const [uploadResult, setUploadResult] = useState<{ success: boolean; updatedCount: number; errors?: string[]; totalProcessed: number } | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importType, setImportType] = useState<'file' | 'paste'>('file');
  const [pastedData, setPastedData] = useState<string>('');
  const [parsedRows, setParsedRows] = useState<{ domainName: string; dr: string; da: string; traffic: string; country: string; spamScore: string }[]>([]);
  const [hoveredOffering, setHoveredOffering] = useState<{ domainId: string; index: number } | null>(null);
  const [editingDomain, setEditingDomain] = useState<Domain | null>(null);
  const [publisherPages, setPublisherPages] = useState<Record<string, number>>({});
  const [showCategorizationModal, setShowCategorizationModal] = useState(false);
  const [categorizationMinimized, setCategorizationMinimized] = useState(false);
  const [categorizationProgress, setCategorizationProgress] = useState<{
    total: number;
    completed: number;
    current: string;
    results: any[];
  } | null>(null);
  const [categorizationResult, setCategorizationResult] = useState<{
    success: boolean;
    updatedCount: number;
    errors?: string[];
    results: any[];
  } | null>(null);
  const [liveCategorizationStatus, setLiveCategorizationStatus] = useState<{
    domains: Array<{
      domainId: string;
      domainName: string;
      status: 'pending' | 'processing' | 'success' | 'error';
      category?: string;
      language?: string;
      country?: string;
      confidence?: string;
      reason?: string;
      error?: string;
      userAction?: 'approved' | 'rejected';
    }>;
    isProcessing: boolean;
    // stopping = Stop pressed, in-flight domains finishing; stopped = run ended early, remaining rows stay 'pending'
    stopping?: boolean;
    stopped?: boolean;
  } | null>(null);
  // Stop flag for the categorization worker loop (checked before each domain)
  const categorizationStopRef = useRef(false);
  // Fetching the full uncategorized list for the header "Categorize All" button
  const [loadingUncategorizedList, setLoadingUncategorizedList] = useState(false);
  const [showApproveDropdown, setShowApproveDropdown] = useState(false);
  const [showMoreActionsDropdown, setShowMoreActionsDropdown] = useState(false);
  // ── DA & Spam Score sheet update (RapidAPI Bulk Moz DA PA SS Checker) ──
  const [showDaModal, setShowDaModal] = useState(false);
  const [daMinimized, setDaMinimized] = useState(false);
  const daStopRef = useRef(false);
  const [daProgress, setDaProgress] = useState<{
    isProcessing: boolean;
    stopped: boolean;
    total: number;
    processed: number;
    updated: number;
    failed: number;
    message: string;
    results: Array<{
      domain: string;
      rowNumber: number;
      status: 'success' | 'notfound' | 'error';
      da?: number | string;
      spamScore?: number | string;
      error?: string;
    }>;
  } | null>(null);
  const [showTrafficModal, setShowTrafficModal] = useState(false);
  const [trafficProgress, setTrafficProgress] = useState<{
    domains: Array<{
      domainId: string;
      domainName: string;
      status: 'pending' | 'processing' | 'success' | 'error';
      organicTraffic?: number;
      country?: string;
      error?: string;
    }>;
    isProcessing: boolean;
  } | null>(null);
  const [showSheetUpdateModal, setShowSheetUpdateModal] = useState(false);
  const [sheetUpdateProgress, setSheetUpdateProgress] = useState<{
    domains: Array<{
      domainId: string;
      domainName: string;
      status: 'pending' | 'success' | 'error';
      updated?: { dr?: number | null; da?: number | null; spamScore?: number | null; traffic?: number | null };
      error?: string;
    }>;
    isProcessing: boolean;
  } | null>(null);
  const [showSheetUpdateConfirmModal, setShowSheetUpdateConfirmModal] = useState(false);
  const [sheetUpdateFields, setSheetUpdateFields] = useState({
    dr: true,
    da: true,
    spamScore: true,
    traffic: true
  });
  const [showRejectDropdown, setShowRejectDropdown] = useState(false);

  // Modal states
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    confirmText?: string;
    cancelText?: string;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });

  const COMMON_REJECTION_REASONS = [
    'Low quality spam site',
    'No / low organic traffic',
    'Poor domain authority',
    'Irrelevant or prohibited niche',
    'Duplicate offering',
    'Price too high for metrics',
  ];

  const [inputModal, setInputModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    placeholder?: string;
    quickReasons?: string[];
    onConfirm: (value: string) => void;
  }>({ isOpen: false, title: '', message: '', placeholder: '', onConfirm: () => {} });

  const [alertModal, setAlertModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    type: 'success' | 'error' | 'info';
    details?: Array<{ domain: string; stats: string }>;
  }>({ isOpen: false, title: '', message: '', type: 'info' });

  const fetchDomains = async () => {
    setLoading(true);
    try {
      // Fetch filtered domains for display
      const params = new URLSearchParams();
      if (filter !== 'all' && filter !== 'update_requests') {
        params.append('status', filter);
      }
      if (filter === 'update_requests') {
        params.append('updateRequests', 'true');
      }
      params.append('page', page.toString());
      params.append('limit', pagination.limit.toString());

      // Add uncategorized filter
      if (showUncategorized) {
        params.append('uncategorized', 'true');
      }

      // Add search query to params
      if (searchQuery.trim()) {
        params.append('search', searchQuery.trim());
      }

      const url = `/api/domains?${params.toString()}`;
      const response = await fetch(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      if (data.success) {
        setDomains(data.domains);
        if (data.stats) {
          setStats(data.stats);
        }
        if (data.pagination) {
          setPagination(data.pagination);
        }
      } else {
        console.error('API returned error:', data.error);
        // Don't update domains on error - keep showing previous data
      }
    } catch (error) {
      console.error('Error fetching domains:', error);
      // Don't update domains on error - keep showing previous data
    } finally {
      setLoading(false);
    }
  };

  // Reset page to 1 and clear selection when filter changes
  useEffect(() => {
    setPage(1);
    setSelectedDomains(new Set());
  }, [filter, showUncategorized]);

  // Fetch domains when page, limit, or filter changes
  useEffect(() => {
    fetchDomains();
  }, [filter, page, pagination.limit, showUncategorized]);

  // Close dropdowns when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.relative')) {
        setShowPendingDropdown(false);
        setShowSheetsDropdown(false);
      }
    };

    if (showPendingDropdown || showSheetsDropdown) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showPendingDropdown, showSheetsDropdown]);

  const handleApproveOffering = async (domainId: string, offeringIndex: number) => {
    try {
      const response = await fetch('/api/domains/approve-offering', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domainId, offeringIndex })
      });
      if (response.ok) {
        fetchDomains();
      }
    } catch (error) {
      console.error('Error approving offering:', error);
    }
  };

  const handleApproveAllWithTraffic = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Approve Pending Offerings',
      message: 'Approve all pending offerings whose domain has organic traffic greater than 0? This cannot be undone in bulk.',
      confirmText: 'Approve',
      cancelText: 'Cancel',
      onConfirm: async () => {
        setApprovingTrafficOfferings(true);
        setApproveProgress({ phase: 'scanning', scanned: 0, approved: 0, total: 0 });
        try {
          const response = await fetch('/api/domains/approve-pending-with-traffic', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
          });

          if (!response.ok || !response.body) {
            throw new Error('Failed to start approval');
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          const outcome: { result: { count: number; domainCount: number } | null; error: string | null } = {
            result: null,
            error: null
          };

          const handleEvent = (evt: any) => {
            if (evt.type === 'scan') {
              setApproveProgress((prev) => ({
                phase: 'scanning',
                scanned: evt.scanned,
                approved: prev?.approved || 0,
                total: prev?.total || 0
              }));
            } else if (evt.type === 'phase') {
              setApproveProgress((prev) => ({
                phase: evt.phase,
                scanned: prev?.scanned || 0,
                approved: prev?.approved || 0,
                total: evt.total ?? prev?.total ?? 0
              }));
            } else if (evt.type === 'progress') {
              setApproveProgress((prev) => ({
                phase: 'approving',
                scanned: prev?.scanned || 0,
                approved: evt.approved,
                total: evt.total
              }));
            } else if (evt.type === 'done') {
              outcome.result = { count: evt.count, domainCount: evt.domainCount };
            } else if (evt.type === 'error') {
              outcome.error = evt.error;
            }
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
              if (line.trim()) handleEvent(JSON.parse(line));
            }
          }
          if (buffer.trim()) handleEvent(JSON.parse(buffer));

          if (outcome.error) throw new Error(outcome.error);

          const result = outcome.result;
          setAlertModal({
            isOpen: true,
            title: 'Success',
            message: result && result.count > 0
              ? `Successfully approved ${result.count} pending offering(s) across ${result.domainCount} domain(s) with traffic.`
              : 'No pending offerings with traffic were found to approve.',
            type: 'success'
          });
          fetchDomains();
        } catch (error: any) {
          console.error('Error approving offerings with traffic:', error);
          setAlertModal({
            isOpen: true,
            title: 'Error',
            message: error?.message || 'Error approving offerings',
            type: 'error'
          });
        } finally {
          setApprovingTrafficOfferings(false);
          setApproveProgress(null);
        }
      }
    });
  };

  // Runs one NDJSON reject sweep endpoint and resolves with its final outcome.
  const runRejectSweep = async (
    kind: 'noTraffic' | 'prohibited',
    endpoint: string
  ): Promise<{ count: number; domainCount: number } | null> => {
    setRejectSweep({ kind, phase: 'scanning', scanned: 0, rejected: 0, total: 0 });

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });

    if (!response.ok || !response.body) {
      throw new Error('Failed to start rejection');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const outcome: { result: { count: number; domainCount: number } | null; error: string | null } = {
      result: null,
      error: null
    };

    const handleEvent = (evt: any) => {
      if (evt.type === 'scan') {
        setRejectSweep((prev) => ({
          kind,
          phase: 'scanning',
          scanned: evt.scanned,
          rejected: prev?.rejected || 0,
          total: prev?.total || 0
        }));
      } else if (evt.type === 'phase') {
        setRejectSweep((prev) => ({
          kind,
          phase: evt.phase,
          scanned: prev?.scanned || 0,
          rejected: prev?.rejected || 0,
          total: evt.total ?? prev?.total ?? 0
        }));
      } else if (evt.type === 'progress') {
        setRejectSweep((prev) => ({
          kind,
          phase: 'rejecting',
          scanned: prev?.scanned || 0,
          rejected: evt.rejected,
          total: evt.total
        }));
      } else if (evt.type === 'done') {
        outcome.result = { count: evt.count, domainCount: evt.domainCount };
      } else if (evt.type === 'error') {
        outcome.error = evt.error;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (line.trim()) handleEvent(JSON.parse(line));
      }
    }
    if (buffer.trim()) handleEvent(JSON.parse(buffer));

    if (outcome.error) throw new Error(outcome.error);
    return outcome.result;
  };

  const handleRejectAllNoTraffic = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Reject Pending Offerings (0 Traffic)',
      message: 'Reject all pending offerings whose domain has 0 organic traffic AND at least 1 of DA / DR / Spam Score above 0? Domains whose stats were never fetched (DR, DA, Traffic and SS all N/A) are never touched. Rejection reason will be "No / low organic traffic". This cannot be undone in bulk.',
      confirmText: 'Reject',
      cancelText: 'Cancel',
      onConfirm: async () => {
        try {
          const result = await runRejectSweep('noTraffic', '/api/domains/reject-pending-no-traffic');
          setAlertModal({
            isOpen: true,
            title: 'Success',
            message: result && result.count > 0
              ? `Rejected ${result.count} pending offering(s) across ${result.domainCount} zero-traffic domain(s) as "No / low organic traffic".`
              : 'No pending offerings matched (0 traffic with at least 1 of DA/DR/SS above 0).',
            type: 'success'
          });
          fetchDomains();
        } catch (error: any) {
          console.error('Error rejecting zero-traffic offerings:', error);
          setAlertModal({
            isOpen: true,
            title: 'Error',
            message: error?.message || 'Error rejecting offerings',
            type: 'error'
          });
        } finally {
          setRejectSweep(null);
        }
      }
    });
  };

  const handleRejectAllProhibited = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Reject Pending Offerings (Prohibited Niche)',
      message: 'Reject all pending offerings whose domain is flagged as a prohibited niche (gambling, adult, CBD, alcohol, vaping, pharma, weapons)? Rejection reason will be "Irrelevant or prohibited niche". Already approved or rejected offerings are never touched. This cannot be undone in bulk.',
      confirmText: 'Reject',
      cancelText: 'Cancel',
      onConfirm: async () => {
        try {
          const result = await runRejectSweep('prohibited', '/api/domains/reject-pending-prohibited');
          setAlertModal({
            isOpen: true,
            title: 'Success',
            message: result && result.count > 0
              ? `Rejected ${result.count} pending offering(s) across ${result.domainCount} prohibited-niche domain(s) as "Irrelevant or prohibited niche".`
              : 'No pending offerings on prohibited-niche domains.',
            type: 'success'
          });
          fetchDomains();
        } catch (error: any) {
          console.error('Error rejecting prohibited-niche offerings:', error);
          setAlertModal({
            isOpen: true,
            title: 'Error',
            message: error?.message || 'Error rejecting offerings',
            type: 'error'
          });
        } finally {
          setRejectSweep(null);
        }
      }
    });
  };

  const handleRejectOffering = async (domainId: string, offeringIndex: number) => {
    setInputModal({
      isOpen: true,
      title: 'Reject Offering',
      message: 'Please enter the reason for rejection:',
      placeholder: 'Enter rejection reason...',
      quickReasons: COMMON_REJECTION_REASONS,
      onConfirm: async (reason) => {
        if (!reason) return;
        try {
          const response = await fetch('/api/domains/reject-offering', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ domainId, offeringIndex, reason })
          });
          if (response.ok) {
            fetchDomains();
          }
        } catch (error) {
          console.error('Error rejecting offering:', error);
        }
      }
    });
  };

  const handleUpdateSEO = async (domainId: string) => {
    try {
      const metrics: any = {};
      if (seoMetrics.domainRating) metrics.domainRating = Number(seoMetrics.domainRating);
      if (seoMetrics.domainAuthority) metrics.domainAuthority = Number(seoMetrics.domainAuthority);
      if (seoMetrics.spamScore) metrics.spamScore = Number(seoMetrics.spamScore);
      if (seoMetrics.organicTraffic) metrics.organicTraffic = Number(seoMetrics.organicTraffic);

      const response = await fetch('/api/domains/update-seo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domainId, seoMetrics: metrics })
      });
      if (response.ok) {
        setEditingSEO(null);
        setSeoMetrics({ domainRating: '', domainAuthority: '', spamScore: '', organicTraffic: '' });
        fetchDomains();
      }
    } catch (error) {
      console.error('Error updating SEO metrics:', error);
    }
  };

  const handleDelete = async (id: string) => {
    setConfirmModal({
      isOpen: true,
      title: 'Delete Domain',
      message: 'Are you sure you want to delete this domain? This action cannot be undone.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      onConfirm: async () => {
        try {
          const response = await fetch('/api/domains/delete', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id })
          });
          if (response.ok) {
            fetchDomains();
          }
        } catch (error) {
          console.error('Error deleting domain:', error);
        }
      }
    });
  };

  const handleSaveDomain = async (updatedDomain: Partial<Domain>) => {
    if (!editingDomain) return;

    try {
      const response = await fetch('/api/domains/update', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editingDomain._id, ...updatedDomain })
      });

      if (response.ok) {
        fetchDomains();
        setEditingDomain(null);
      } else {
        throw new Error('Failed to update domain');
      }
    } catch (error) {
      console.error('Error updating domain:', error);
      throw error;
    }
  };

  const handleSaveOffering = async (domainId: string, offeringIndex: number, offering: PublisherOffering) => {
    try {
      const response = await fetch('/api/domains/update-offering', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domainId, offeringIndex, offering })
      });
      if (response.ok) {
        fetchDomains();
      }
    } catch (error) {
      console.error('Error updating offering:', error);
    }
  };

  // All filters (status, prohibited, update requests, uncategorized) are applied server-side
  const getFilteredDomains = () => domains;

  const toggleSelectDomain = (domainId: string) => {
    setSelectedDomains(prev => {
      const newSet = new Set(prev);
      if (newSet.has(domainId)) {
        newSet.delete(domainId);
      } else {
        newSet.add(domainId);
      }
      return newSet;
    });
  };

  const toggleSelectAll = () => {
    const filteredDomains = getFilteredDomains();
    if (selectedDomains.size === filteredDomains.length) {
      setSelectedDomains(new Set());
    } else {
      setSelectedDomains(new Set(filteredDomains.map(d => d._id)));
    }
  };

  const selectAllDomainsInFilter = async () => {
    try {
      // Fetch all domain IDs for the current filter using the dedicated IDs endpoint
      const params = new URLSearchParams();

      // Note: with_owner and reseller_only filters need special handling since they're client-side
      if (filter !== 'all' && filter !== 'update_requests') {
        params.append('status', filter);
      }
      if (filter === 'update_requests') {
        params.append('updateRequests', 'true');
      }
      if (showUncategorized) {
        params.append('uncategorized', 'true');
      }
      if (searchQuery.trim()) {
        params.append('search', searchQuery.trim());
      }

      // For with_owner and reseller_only, we need to fetch all domains with offerings info
      if (filter === 'with_owner' || filter === 'reseller_only') {
        // Fetch in batches to avoid URI too long errors
        const batchSize = 200;
        let allDomainIds: string[] = [];
        let currentPage = 1;
        let hasMore = true;

        while (hasMore) {
          const batchParams = new URLSearchParams();
          if (showUncategorized) batchParams.append('uncategorized', 'true');
          if (searchQuery.trim()) batchParams.append('search', searchQuery.trim());
          batchParams.append('page', currentPage.toString());
          batchParams.append('limit', batchSize.toString());

          const response = await fetch(`/api/domains?${batchParams.toString()}`);
          const data = await response.json();

          if (!data.success || !data.domains || data.domains.length === 0) {
            hasMore = false;
            break;
          }

          // Filter domains based on with_owner or reseller_only
          const filteredBatch = data.domains.filter((domain: Domain) => {
            if (filter === 'with_owner') {
              return domain.publisherOfferings.some(o => o.domainType === 'owner');
            } else if (filter === 'reseller_only') {
              return domain.publisherOfferings.some(o => o.domainType === 'reseller') &&
                     !domain.publisherOfferings.some(o => o.domainType === 'owner');
            }
            return true;
          });

          allDomainIds = [...allDomainIds, ...filteredBatch.map((d: Domain) => d._id)];

          if (data.domains.length < batchSize) {
            hasMore = false;
          } else {
            currentPage++;
          }
        }

        setSelectedDomains(new Set(allDomainIds));
      } else {
        // Use the IDs endpoint for other filters
        const response = await fetch(`/api/domains/ids?${params.toString()}`);
        const data = await response.json();

        if (data.success && data.domainIds) {
          setSelectedDomains(new Set(data.domainIds));
        }
      }
    } catch (error) {
      console.error('Error selecting all domains:', error);
    }
  };

  const clearSelection = () => {
    setSelectedDomains(new Set());
  };

  const handleBulkApprovePending = async () => {
    if (selectedDomains.size === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain',
        type: 'error'
      });
      return;
    }

    try {
      // Get counts from server
      const countResponse = await fetch('/api/domains/count-offerings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domainIds: Array.from(selectedDomains),
          pendingOnly: true
        })
      });
      const countData = await countResponse.json();

      if (!countData.success) {
        throw new Error('Failed to count offerings');
      }

      if (countData.pending === 0) {
        setAlertModal({
          isOpen: true,
          title: 'No Pending Offerings',
          message: 'No pending offerings found in selected domains',
          type: 'info'
        });
        return;
      }

      setConfirmModal({
        isOpen: true,
        title: 'Approve Pending Offerings',
        message: `Are you sure you want to approve ${countData.pending} pending offering(s) for ${countData.domainCount} selected domain(s)?`,
        confirmText: 'Approve',
        cancelText: 'Cancel',
        onConfirm: async () => {
          try {
            const response = await fetch('/api/domains/bulk-approve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                domainIds: Array.from(selectedDomains),
                approveAll: false
              })
            });

            const data = await response.json();
            if (!data.success) {
              throw new Error('Failed to approve offerings');
            }

            setAlertModal({
              isOpen: true,
              title: 'Success',
              message: `Successfully approved ${data.count} pending offering(s)`,
              type: 'success'
            });
            fetchDomains();
            setSelectedDomains(new Set());
          } catch (error) {
            console.error('Error bulk approving:', error);
            setAlertModal({
              isOpen: true,
              title: 'Error',
              message: 'Error approving offerings',
              type: 'error'
            });
          }
        }
      });
    } catch (error) {
      console.error('Error counting offerings:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error counting offerings',
        type: 'error'
      });
    }
  };

  const handleBulkApproveAll = async () => {
    if (selectedDomains.size === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain',
        type: 'error'
      });
      return;
    }

    try {
      // Get counts from server
      const countResponse = await fetch('/api/domains/count-offerings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domainIds: Array.from(selectedDomains),
          pendingOnly: false
        })
      });
      const countData = await countResponse.json();

      if (!countData.success) {
        throw new Error('Failed to count offerings');
      }

      setConfirmModal({
        isOpen: true,
        title: 'Approve All Offerings',
        message: `Are you sure you want to approve all publisher offerings (including already approved/rejected) for ${countData.domainCount} selected domain(s)? This will approve ${countData.total} offering(s) in total.`,
        confirmText: 'Approve All',
        cancelText: 'Cancel',
        onConfirm: async () => {
          try {
            const response = await fetch('/api/domains/bulk-approve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                domainIds: Array.from(selectedDomains),
                approveAll: true
              })
            });

            const data = await response.json();
            if (!data.success) {
              throw new Error('Failed to approve offerings');
            }

            setAlertModal({
              isOpen: true,
              title: 'Success',
              message: `Successfully approved ${data.count} offering(s) across ${data.domainCount} domain(s)`,
              type: 'success'
            });
            fetchDomains();
            setSelectedDomains(new Set());
          } catch (error) {
            console.error('Error bulk approving:', error);
            setAlertModal({
              isOpen: true,
              title: 'Error',
              message: 'Error approving offerings',
              type: 'error'
            });
          }
        }
      });
    } catch (error) {
      console.error('Error counting offerings:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error counting offerings',
        type: 'error'
      });
    }
  };

  const handleBulkRejectPending = async () => {
    if (selectedDomains.size === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain',
        type: 'error'
      });
      return;
    }

    try {
      // Get counts from server
      const countResponse = await fetch('/api/domains/count-offerings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domainIds: Array.from(selectedDomains),
          pendingOnly: true
        })
      });
      const countData = await countResponse.json();

      if (!countData.success) {
        throw new Error('Failed to count offerings');
      }

      if (countData.pending === 0) {
        setAlertModal({
          isOpen: true,
          title: 'No Pending Offerings',
          message: 'No pending offerings found in selected domains',
          type: 'info'
        });
        return;
      }

      setInputModal({
        isOpen: true,
        title: 'Reject Pending Offerings',
        message: `Enter rejection reason for ${countData.pending} pending offering(s):`,
        placeholder: 'Enter rejection reason...',
        quickReasons: COMMON_REJECTION_REASONS,
        onConfirm: async (reason) => {
          if (!reason) return;
          try {
            const response = await fetch('/api/domains/bulk-reject', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                domainIds: Array.from(selectedDomains),
                rejectAll: false,
                reason: reason
              })
            });

            const data = await response.json();
            if (!data.success) {
              throw new Error('Failed to reject offerings');
            }

            setAlertModal({
              isOpen: true,
              title: 'Success',
              message: `Successfully rejected ${data.count} pending offering(s)`,
              type: 'success'
            });
            fetchDomains();
            setSelectedDomains(new Set());
          } catch (error) {
            console.error('Error bulk rejecting:', error);
            setAlertModal({
              isOpen: true,
              title: 'Error',
              message: 'Error rejecting offerings',
              type: 'error'
            });
          }
        }
      });
    } catch (error) {
      console.error('Error counting offerings:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error counting offerings',
        type: 'error'
      });
    }
  };

  const handleBulkRejectAll = async () => {
    if (selectedDomains.size === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain',
        type: 'error'
      });
      return;
    }

    try {
      // Get counts from server
      const countResponse = await fetch('/api/domains/count-offerings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domainIds: Array.from(selectedDomains),
          pendingOnly: false
        })
      });
      const countData = await countResponse.json();

      if (!countData.success) {
        throw new Error('Failed to count offerings');
      }

      setInputModal({
        isOpen: true,
        title: 'Reject All Offerings',
        message: `Enter rejection reason for all ${countData.total} offering(s) (including already approved/rejected):`,
        placeholder: 'Enter rejection reason...',
        quickReasons: COMMON_REJECTION_REASONS,
        onConfirm: async (reason) => {
          if (!reason) return;
          try {
            const response = await fetch('/api/domains/bulk-reject', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                domainIds: Array.from(selectedDomains),
                rejectAll: true,
                reason: reason
              })
            });

            const data = await response.json();
            if (!data.success) {
              throw new Error('Failed to reject offerings');
            }

            setAlertModal({
              isOpen: true,
              title: 'Success',
              message: `Successfully rejected ${data.count} offering(s) across ${data.domainCount} domain(s)`,
              type: 'success'
            });
            fetchDomains();
            setSelectedDomains(new Set());
          } catch (error) {
            console.error('Error bulk rejecting:', error);
            setAlertModal({
              isOpen: true,
              title: 'Error',
              message: 'Error rejecting offerings',
              type: 'error'
            });
          }
        }
      });
    } catch (error) {
      console.error('Error counting offerings:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error counting offerings',
        type: 'error'
      });
    }
  };

  const exportToCSV = () => {
    const filteredDomains = getFilteredDomains();
    const domainsToExport = filteredDomains.filter(d => selectedDomains.has(d._id));

    if (domainsToExport.length === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain to export',
        type: 'error'
      });
      return;
    }

    // Create CSV content
    const headers = ['Domain Name', 'DR', 'DA', 'Spam Score', 'Traffic'];
    const rows = domainsToExport.map(domain => [
      domain.domainName,
      domain.domainRating || '',
      domain.domainAuthority || '',
      domain.spamScore || '',
      domain.organicTraffic || ''
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.map(cell => `"${cell}"`).join(','))
    ].join('\n');

    // Create download link
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `domains_export_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const syncNADomainsFromSheet = async () => {
    try {
      setSyncingFromSheet(true);

      const response = await fetch('/api/domains/sync-na-from-sheet', {
        method: 'POST',
      });

      const data = await response.json();

      if (!data.success) {
        setAlertModal({
          isOpen: true,
          title: 'Sync Failed',
          message: data.error || 'Failed to sync N/A domains from sheet',
          type: 'error'
        });
        return;
      }

      const { summary, results } = data;
      const successfulDomains = results?.filter((r: any) => r.success) || [];

      setAlertModal({
        isOpen: true,
        title: 'Sync Complete',
        message: `Successfully synced ${summary.updated} domains from sheet. ${summary.failed} failed.`,
        type: 'success',
        details: successfulDomains.length > 0 ? successfulDomains.map((d: any) => ({
          domain: d.domainName,
          stats: `DR ${d.updated?.dr || 'N/A'} | DA ${d.updated?.da || 'N/A'} | Traffic ${d.updated?.traffic || 'N/A'} | SS ${d.updated?.spamScore || 'N/A'}`
        })) : undefined
      });

      // Refresh domains to show updated stats
      fetchDomains();
    } catch (error) {
      console.error('Error syncing from sheet:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error syncing domains from sheet',
        type: 'error'
      });
    } finally {
      setSyncingFromSheet(false);
    }
  };

  const uploadNADomainsToSheet = async () => {
    try {
      setUploadingCSV(true);

      const response = await fetch('/api/domains/upload-na-to-sheet', {
        method: 'POST',
      });

      const data = await response.json();

      if (!data.success) {
        setAlertModal({
          isOpen: true,
          title: 'Upload Failed',
          message: data.error || 'Failed to upload N/A domains to sheet',
          type: 'error'
        });
        return;
      }

      setAlertModal({
        isOpen: true,
        title: 'Upload Successful',
        message: `Successfully uploaded ${data.count} N/A domains to Google Sheet (rows ${data.startRow}-${data.endRow})`,
        type: 'success'
      });
    } catch (error) {
      console.error('Error uploading N/A domains to sheet:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error uploading N/A domains to sheet',
        type: 'error'
      });
    } finally {
      setUploadingCSV(false);
    }
  };

  const uploadUpdateStatsToSheet = async () => {
    try {
      setUploadingUpdateStats(true);

      const response = await fetch('/api/domains/upload-update-stats-to-sheet', {
        method: 'POST',
      });

      const data = await response.json();

      if (!data.success) {
        setAlertModal({
          isOpen: true,
          title: 'Upload Failed',
          message: data.error || 'Failed to upload updateStats domains to sheet',
          type: 'error'
        });
        return;
      }

      setAlertModal({
        isOpen: true,
        title: 'Upload Successful',
        message: `Successfully uploaded ${data.count} updateStats domains to Google Sheet (rows ${data.startRow}-${data.endRow})`,
        type: 'success'
      });
    } catch (error) {
      console.error('Error uploading updateStats domains to sheet:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error uploading updateStats domains to sheet',
        type: 'error'
      });
    } finally {
      setUploadingUpdateStats(false);
    }
  };

  const syncUpdateStatsFromSheet = async () => {
    try {
      setSyncingUpdateStatsFromSheet(true);

      const response = await fetch('/api/domains/sync-update-stats-from-sheet', {
        method: 'POST',
      });

      const data = await response.json();

      if (!data.success) {
        setAlertModal({
          isOpen: true,
          title: 'Sync Failed',
          message: data.error || 'Failed to sync updateStats domains from sheet',
          type: 'error'
        });
        return;
      }

      const { updatedCount, updates, errors } = data;

      // Combine successful updates and errors for display
      const allDetails = [
        ...(updates?.length > 0 ? updates.map((d: any) => ({
          domain: d.domain,
          stats: `✓ DR ${d.updated?.dr || 'N/A'} | DA ${d.updated?.da || 'N/A'} | Traffic ${d.updated?.traffic || 'N/A'} | SS ${d.updated?.spamScore || 'N/A'}${d.updated?.country ? ` | Country: ${d.updated.country}` : ''}`
        })) : []),
        ...(errors?.length > 0 ? errors.map((e: any) => ({
          domain: e.domain,
          stats: `✗ Error: ${e.error}`
        })) : [])
      ];

      setAlertModal({
        isOpen: true,
        title: 'Sync Complete',
        message: `Successfully synced ${updatedCount} domains from updateStats sheet. ${errors?.length || 0} failed.`,
        type: updatedCount > 0 ? 'success' : 'error',
        details: allDetails.length > 0 ? allDetails : undefined
      });

      // Refresh domains to show updated stats
      fetchDomains();
    } catch (error) {
      console.error('Error syncing updateStats from sheet:', error);
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'Error syncing updateStats domains from sheet',
        type: 'error'
      });
    } finally {
      setSyncingUpdateStatsFromSheet(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text');
    setPastedData(text);

    // Parse the pasted data
    const lines = text.split('\n').filter(line => line.trim());
    if (lines.length === 0) return;

    const rows = lines.map(line => {
      const values = line.split('\t').map(v => v.trim());
      return {
        domainName: values[0] || '',
        dr: values[1] || '',
        da: values[2] || '',
        spamScore: values[3] || '',
        traffic: values[4] || '',
        country: values[5] || ''
      };
    });

    setParsedRows(rows);
  };

  const handleBulkUpdate = async () => {
    if (parsedRows.length === 0) return;

    setUploadingCSV(true);

    try {
      const updates = parsedRows.map(row => {
        const update: any = { domainName: row.domainName };

        if (row.dr && row.dr.trim() !== '' && !isNaN(Number(row.dr))) {
          update.domainRating = Number(row.dr);
        }
        if (row.da && row.da.trim() !== '' && !isNaN(Number(row.da))) {
          update.domainAuthority = Number(row.da);
        }
        if (row.traffic && row.traffic.trim() !== '' && !isNaN(Number(row.traffic))) {
          update.organicTraffic = Number(row.traffic);
        }
        if (row.country && row.country.trim() !== '') {
          update.country = row.country.trim();
        }
        if (row.spamScore && row.spamScore.trim() !== '' && !isNaN(Number(row.spamScore))) {
          update.spamScore = Number(row.spamScore);
        }

        return update;
      }).filter(update => Object.keys(update).length > 1); // Only include updates with data

      if (updates.length === 0) {
        setUploadResult({
          success: false,
          updatedCount: 0,
          errors: ['No valid updates found. Make sure you have domain names and at least one metric with values.'],
          totalProcessed: 0
        });
        setUploadingCSV(false);
        setShowImportModal(false);
        return;
      }

      const response = await fetch('/api/domains/bulk-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates })
      });

      const result = await response.json();

      if (response.ok) {
        setUploadResult({
          success: true,
          updatedCount: result.updatedCount || 0,
          errors: result.errors,
          totalProcessed: updates.length
        });
        fetchDomains();
      } else {
        setUploadResult({
          success: false,
          updatedCount: 0,
          errors: [result.error || 'Failed to update domains'],
          totalProcessed: updates.length
        });
      }

      setShowImportModal(false);
      setPastedData('');
      setParsedRows([]);
    } catch (error) {
      console.error('Error processing data:', error);
      setUploadResult({
        success: false,
        updatedCount: 0,
        errors: ['Error processing data'],
        totalProcessed: 0
      });
      setShowImportModal(false);
    } finally {
      setUploadingCSV(false);
    }
  };

  const handleAutoCategorize = async () => {
    const selectedDomainsList = domains.filter(d => selectedDomains.has(d._id));

    if (selectedDomainsList.length === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain to categorize',
        type: 'error'
      });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Auto-Categorize Domains',
      message: `Are you sure you want to auto-categorize ${selectedDomainsList.length} selected domain(s)? This will use AI to detect the category, language, and country for each domain.`,
      confirmText: 'Start Categorization',
      cancelText: 'Cancel',
      onConfirm: async () => {
        await startCategorizationProcess(selectedDomainsList);
      }
    });
  };

  // ── Header button: AI-categorize EVERY uncategorized domain (not just the
  // 1000 the select-all can grab). Fetches the full id+name list from a
  // dedicated route, then runs the same per-domain loop with 3 workers. ──
  const handleCategorizeAllUncategorized = () => {
    if (liveCategorizationStatus?.isProcessing) {
      setAlertModal({
        isOpen: true,
        title: 'Categorization Running',
        message: 'A categorization run is already in progress. Stop it or wait for it to finish first.',
        type: 'error'
      });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Auto-Categorize All Uncategorized Domains',
      message: `Run the AI categorizer over all ${stats.uncategorized.toLocaleString()} uncategorized domain(s)? It detects the category, language and country for each one, processes 3 domains at a time, and keeps running while the window is minimized. You can stop it at any point; domains already processed keep their result.`,
      confirmText: 'Start Categorization',
      cancelText: 'Cancel',
      onConfirm: async () => {
        setLoadingUncategorizedList(true);
        try {
          const response = await fetch('/api/domains/uncategorized');
          const data = await response.json();
          if (!response.ok || !data.success) {
            throw new Error(data.error || 'Failed to load uncategorized domains');
          }
          if (!data.domains || data.domains.length === 0) {
            setAlertModal({
              isOpen: true,
              title: 'Nothing to Categorize',
              message: 'There are no uncategorized domains right now.',
              type: 'success'
            });
            return;
          }
          await startCategorizationProcess(data.domains, 3);
        } catch (error: any) {
          console.error('Error loading uncategorized domains:', error);
          setAlertModal({
            isOpen: true,
            title: 'Could Not Start',
            message: error.message || 'Failed to load uncategorized domains',
            type: 'error'
          });
        } finally {
          setLoadingUncategorizedList(false);
        }
      }
    });
  };

  const stopCategorization = () => {
    categorizationStopRef.current = true;
    setLiveCategorizationStatus(prev => prev ? { ...prev, stopping: true } : prev);
  };

  // ── Fetch DA + Spam Score from RapidAPI (Moz data) and fill empty sheet rows ──
  const handleUpdateDaFromSheet = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Update DA & Spam Score',
      message:
        'Fetch DA & Spam Score (Moz data via RapidAPI) for every empty (or ERROR) row in the Google Sheet and fill them in. Each request covers up to 500 domains and counts once against the RapidAPI plan quota. Continue?',
      confirmText: 'Fetch & Fill',
      cancelText: 'Cancel',
      onConfirm: async () => {
        await startDaUpdateProcess();
      },
    });
  };

  const stopDaUpdate = () => {
    daStopRef.current = true;
    setDaProgress((prev) => (prev ? { ...prev, message: 'Stopping after the current batch…' } : prev));
  };

  const startDaUpdateProcess = async () => {
    daStopRef.current = false;
    // Chunk size comes from the route's `list` response (RapidAPI allows up to 500 URLs
    // per request and bills per REQUEST, so the server sends the biggest batch it can).
    let CHUNK = 500;
    // Short pause between chunks: RapidAPI throttles per request, not per URL.
    const PACE_MS = 1500;
    const MAX_429_RETRIES = 5; // on a per-second 429, wait and retry the same chunk
    const RATE_LIMIT_WAIT_MS = 5000; // RapidAPI Pro plan: 1 request/second, a few seconds clears it

    setDaProgress({
      isProcessing: true,
      stopped: false,
      total: 0,
      processed: 0,
      updated: 0,
      failed: 0,
      message: 'Reading the sheet…',
      results: [],
    });
    setDaMinimized(false);
    setShowDaModal(true);

    // Step 1: get the work-list (rows that need DA/SS)
    let pending: { rowNumber: number; domain: string }[] = [];
    try {
      const res = await fetch('/api/domains/update-da-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'list' }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed to read sheet');
      pending = data.pending || [];
      if (Number(data.batchSize) > 0) CHUNK = Math.min(500, Number(data.batchSize));
    } catch (error: any) {
      setDaProgress((prev) =>
        prev ? { ...prev, isProcessing: false, message: error.message || 'Failed to read sheet.' } : prev
      );
      return;
    }

    if (pending.length === 0) {
      setDaProgress((prev) =>
        prev ? { ...prev, isProcessing: false, message: 'All rows already have DA & Spam Score.' } : prev
      );
      return;
    }

    setDaProgress((prev) =>
      prev ? { ...prev, total: pending.length, message: `Found ${pending.length} domain(s) to update.` } : prev
    );

    // Step 2: loop through chunks of CHUNK domains, updating the modal after each
    let updated = 0;
    let failed = 0;
    let processed = 0;

    for (let i = 0; i < pending.length; i += CHUNK) {
      if (daStopRef.current) break;

      const items = pending.slice(i, i + CHUNK);

      // Fetch this chunk, retrying on rate-limit (429) so no rows are lost.
      let chunkResults: any[] | null = null;
      let rateLimited = false;
      for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
        if (daStopRef.current) break;
        try {
          const res = await fetch('/api/domains/update-da-sheet', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'chunk', items }),
          });
          const data = await res.json();
          const results = data.success ? data.results || [] : [];

          // Detect a rate-limit: route reports it per-row as a 429 error.
          // A monthly QUOTA 429 cannot be waited out: stop the run instead of retrying.
          const errText = [data.error || '', ...results.map((r: any) => (r.status === 'error' ? r.error || '' : ''))].join(' ');
          const isQuotaExceeded = /quota exceeded/i.test(errText);
          const isRateLimited = !isQuotaExceeded && /429|rate limit/i.test(errText);

          if (isQuotaExceeded) {
            daStopRef.current = true;
            setDaProgress((prev) =>
              prev ? { ...prev, message: 'RapidAPI monthly quota exceeded. Upgrade the plan and run again; the remaining rows stay empty.' } : prev
            );
            chunkResults = results;
            break;
          }

          if (isRateLimited && attempt < MAX_429_RETRIES) {
            rateLimited = true;
            const waitS = Math.round(RATE_LIMIT_WAIT_MS / 1000);
            for (let s = waitS; s > 0 && !daStopRef.current; s--) {
              setDaProgress((prev) =>
                prev ? { ...prev, message: `Rate limit hit, waiting ${s}s before retrying…` } : prev
              );
              await new Promise((r) => setTimeout(r, 1000));
            }
            continue; // retry the same chunk
          }

          if (!data.success) {
            // Non-rate-limit route error → mark the chunk's rows ERROR
            items.forEach((it: { rowNumber: number; domain: string }) =>
              results.push({ domain: it.domain, rowNumber: it.rowNumber, status: 'error', error: data.error })
            );
          }
          chunkResults = results;
          break;
        } catch (error: any) {
          // Network-level failure → mark the chunk's rows ERROR (no retry loop)
          chunkResults = items.map((it: { rowNumber: number; domain: string }) => ({
            domain: it.domain,
            rowNumber: it.rowNumber,
            status: 'error' as const,
            error: error.message,
          }));
          break;
        }
      }

      if (daStopRef.current) break;
      if (!chunkResults) continue; // stopped mid-retry

      chunkResults.forEach((r: any) => {
        if (r.status === 'success') updated++;
        else failed++;
      });
      processed += items.length;

      setDaProgress((prev) =>
        prev
          ? {
              ...prev,
              processed,
              updated,
              failed,
              message: `Processing… ${processed}/${pending.length}`,
              results: [...chunkResults, ...prev.results], // newest on top
            }
          : prev
      );

      // Small pause between chunks (skip after the last one).
      // If we just waited out a rate limit, the window already reset — no extra pause.
      if (i + CHUNK < pending.length && !daStopRef.current && !rateLimited) {
        await new Promise((r) => setTimeout(r, PACE_MS));
      }
    }

    const wasStopped = daStopRef.current;
    setDaProgress((prev) =>
      prev
        ? {
            ...prev,
            isProcessing: false,
            stopped: wasStopped,
            message: wasStopped
              ? `Stopped. Updated ${updated}, failed/N-A ${failed} (of ${pending.length}).`
              : `Done. Updated ${updated}, failed/N-A ${failed} (of ${pending.length}).`,
          }
        : prev
    );

    // Refresh the table so any DB-derived view reflects nothing changed (sheet-only),
    // but clear selection just in case.
    setSelectedDomains(new Set());
  };

  const handleGetTraffic = async () => {
    const selectedDomainsList = domains.filter(d => selectedDomains.has(d._id));

    if (selectedDomainsList.length === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain to fetch traffic data',
        type: 'error'
      });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Get Domain Traffic',
      message: `Are you sure you want to fetch traffic data for ${selectedDomainsList.length} selected domain(s) using DataForSEO API? This will use API credits.`,
      confirmText: 'Fetch Traffic',
      cancelText: 'Cancel',
      onConfirm: async () => {
        await startTrafficFetchProcess(selectedDomainsList);
      }
    });
  };

  const startTrafficFetchProcess = async (selectedDomainsList: Domain[]) => {
    // Initialize status for all domains
    const initialStatus = selectedDomainsList.map(d => ({
      domainId: d._id,
      domainName: d.domainName,
      status: 'pending' as const,
    }));

    setTrafficProgress({
      domains: initialStatus,
      isProcessing: true,
    });
    setShowTrafficModal(true);

    let successCount = 0;
    const allErrors: string[] = [];

    // Process domains one by one
    for (let i = 0; i < selectedDomainsList.length; i++) {
      const domain = selectedDomainsList[i];

      // Update status to processing
      setTrafficProgress(prev => prev ? {
        ...prev,
        domains: prev.domains.map((d, idx) =>
          idx === i ? { ...d, status: 'processing' as const } : d
        ),
      } : null);

      try {
        // Call API for single domain
        const response = await fetch('/api/domains/get-traffic', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domainIds: [domain._id]
          })
        });

        const data = await response.json();

        if (data.success && data.results && data.results.length > 0) {
          const result = data.results[0];

          if (result.success) {
            successCount++;
            // Update status to success
            setTrafficProgress(prev => prev ? {
              ...prev,
              domains: prev.domains.map((d, idx) =>
                idx === i ? {
                  ...d,
                  status: 'success' as const,
                  organicTraffic: Math.round(result.organicTraffic),
                  country: result.country,
                } : d
              ),
            } : null);
          } else {
            allErrors.push(`${domain.domainName}: ${result.error || 'Unknown error'}`);
            // Update status to error
            setTrafficProgress(prev => prev ? {
              ...prev,
              domains: prev.domains.map((d, idx) =>
                idx === i ? {
                  ...d,
                  status: 'error' as const,
                  error: result.error || 'Failed to fetch traffic',
                } : d
              ),
            } : null);
          }
        } else {
          allErrors.push(`${domain.domainName}: ${data.error || 'Failed to fetch traffic'}`);
          setTrafficProgress(prev => prev ? {
            ...prev,
            domains: prev.domains.map((d, idx) =>
              idx === i ? {
                ...d,
                status: 'error' as const,
                error: data.error || 'Failed to fetch traffic',
              } : d
            ),
          } : null);
        }
      } catch (error: any) {
        console.error(`Error fetching traffic for ${domain.domainName}:`, error);
        allErrors.push(`${domain.domainName}: ${error.message}`);
        setTrafficProgress(prev => prev ? {
          ...prev,
          domains: prev.domains.map((d, idx) =>
            idx === i ? {
              ...d,
              status: 'error' as const,
              error: error.message,
            } : d
          ),
        } : null);
      }
    }

    // Mark processing as complete
    setTrafficProgress(prev => prev ? { ...prev, isProcessing: false } : null);

    // Refresh domains list
    fetchDomains();
    setSelectedDomains(new Set());
  };

  const handleUpdateFromSheet = async () => {
    const selectedDomainsList = domains.filter(d => selectedDomains.has(d._id));

    if (selectedDomainsList.length === 0) {
      setAlertModal({
        isOpen: true,
        title: 'No Selection',
        message: 'Please select at least one domain to update from sheet',
        type: 'error'
      });
      return;
    }

    // Show custom confirmation modal with checkboxes
    setShowSheetUpdateConfirmModal(true);
  };

  const confirmSheetUpdate = async () => {
    const selectedDomainsList = domains.filter(d => selectedDomains.has(d._id));
    setShowSheetUpdateConfirmModal(false);
    await startSheetUpdateProcess(selectedDomainsList);
  };

  const startSheetUpdateProcess = async (selectedDomainsList: Domain[]) => {
    // Initialize status for all domains
    const initialStatus = selectedDomainsList.map(d => ({
      domainId: d._id,
      domainName: d.domainName,
      status: 'pending' as const,
    }));

    setSheetUpdateProgress({
      domains: initialStatus,
      isProcessing: true,
    });
    setShowSheetUpdateModal(true);

    try {
      // Call API with all domain IDs at once and selected fields
      const response = await fetch('/api/domains/update-from-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domainIds: selectedDomainsList.map(d => d._id),
          updateFields: sheetUpdateFields
        })
      });

      const data = await response.json();

      if (data.success && data.results) {
        // Update progress with results
        setSheetUpdateProgress(prev => prev ? {
          ...prev,
          domains: data.results.map((result: any) => ({
            domainId: result.domainId,
            domainName: result.domainName,
            status: result.success ? 'success' as const : 'error' as const,
            updated: result.updated,
            error: result.error,
          })),
          isProcessing: false,
        } : null);
      } else {
        setAlertModal({
          isOpen: true,
          title: 'Update Failed',
          message: data.error || 'Failed to update domains from sheet',
          type: 'error'
        });
        setShowSheetUpdateModal(false);
        setSheetUpdateProgress(null);
      }

      // Refresh domains list
      fetchDomains();
      setSelectedDomains(new Set());
    } catch (error: any) {
      console.error('Error updating from sheet:', error);
      setAlertModal({
        isOpen: true,
        title: 'Update Failed',
        message: error.message || 'Failed to update domains from sheet',
        type: 'error'
      });
      setShowSheetUpdateModal(false);
      setSheetUpdateProgress(null);
    }
  };

  // Runs the AI categorizer over a list, one API call per domain, with
  // `concurrency` parallel workers (1 = the original sequential behaviour).
  // Stop (categorizationStopRef) is honoured between domains; in-flight calls finish.
  const startCategorizationProcess = async (
    selectedDomainsList: Pick<Domain, '_id' | 'domainName'>[],
    concurrency: number = 1
  ) => {
    categorizationStopRef.current = false;

    // Initialize live status for all domains
    const initialStatus = selectedDomainsList.map(d => ({
      domainId: d._id,
      domainName: d.domainName,
      status: 'pending' as const,
    }));

    setLiveCategorizationStatus({
      domains: initialStatus,
      isProcessing: true,
      stopping: false,
      stopped: false,
    });
    setCategorizationMinimized(false);
    setShowCategorizationModal(true);

    type LiveDomain = NonNullable<typeof liveCategorizationStatus>['domains'][number];
    const updateDomainStatus = (i: number, patch: Partial<LiveDomain>) => {
      setLiveCategorizationStatus(prev => prev ? {
        ...prev,
        domains: prev.domains.map((d, idx) => idx === i ? { ...d, ...patch } : d),
      } : null);
    };

    const processDomain = async (i: number) => {
      const domain = selectedDomainsList[i];
      updateDomainStatus(i, { status: 'processing' });

      try {
        // Call API for single domain
        const response = await fetch('/api/domains/categorize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ domainIds: [domain._id] })
        });

        const data = await response.json();

        if (data.success && data.results && data.results.length > 0) {
          const result = data.results[0];

          if (result.categoryId) {
            updateDomainStatus(i, {
              status: 'success',
              category: result.suggestedCategory,
              language: result.suggestedLanguage,
              country: result.suggestedCountry,
              confidence: result.confidence,
              reason: result.reason,
            });
          } else {
            updateDomainStatus(i, { status: 'error', error: result.reason || 'Failed to categorize' });
          }
        } else {
          updateDomainStatus(i, { status: 'error', error: data.error || 'Failed to categorize' });
        }
      } catch (error: any) {
        console.error(`Error categorizing ${domain.domainName}:`, error);
        updateDomainStatus(i, { status: 'error', error: error.message });
      }
    };

    // Worker pool: each worker pulls the next index until the list is drained or Stop is pressed
    let nextIndex = 0;
    const worker = async () => {
      while (!categorizationStopRef.current) {
        const i = nextIndex++;
        if (i >= selectedDomainsList.length) return;
        await processDomain(i);
      }
    };
    const workerCount = Math.max(1, Math.min(concurrency, selectedDomainsList.length));
    await Promise.all(Array.from({ length: workerCount }, worker));

    // Mark processing as complete (or stopped: untouched rows stay pending)
    const wasStopped = categorizationStopRef.current;
    setLiveCategorizationStatus(prev => prev ? { ...prev, isProcessing: false, stopping: false, stopped: wasStopped } : null);

    // Refresh domains list
    fetchDomains();
    setSelectedDomains(new Set());
  };

  const handleCategorizationApprove = async (domainId: string, idx: number) => {
    try {
      // Get the domain to find all offerings
      const domain = domains.find(d => d._id === domainId);
      if (!domain) return;

      // Approve all offerings for this domain
      const promises = domain.publisherOfferings.map((offering, offeringIndex) =>
        fetch('/api/domains/approve-offering', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domainId,
            offeringIndex
          })
        })
      );

      await Promise.all(promises);

      setLiveCategorizationStatus(prev => prev ? {
        ...prev,
        domains: prev.domains.map((d, i) =>
          i === idx ? { ...d, userAction: 'approved' as const } : d
        ),
      } : null);
    } catch (error) {
      console.error('Error approving domain:', error);
    }
  };

  const handleCategorizationReject = async (domainId: string, idx: number) => {
    try {
      // Get the domain to find all offerings
      const domain = domains.find(d => d._id === domainId);
      if (!domain) return;

      const reason = 'Rejected during bulk categorization';

      // Reject all offerings for this domain
      const promises = domain.publisherOfferings.map((offering, offeringIndex) =>
        fetch('/api/domains/reject-offering', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domainId,
            offeringIndex,
            reason
          })
        })
      );

      await Promise.all(promises);

      setLiveCategorizationStatus(prev => prev ? {
        ...prev,
        domains: prev.domains.map((d, i) =>
          i === idx ? { ...d, userAction: 'rejected' as const } : d
        ),
      } : null);
    } catch (error) {
      console.error('Error rejecting domain:', error);
    }
  };

  const handleCSVUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setUploadingCSV(true);

    try {
      const text = await file.text();
      const lines = text.split('\n');
      const headers = lines[0].split(',').map(h => h.trim().replace(/"/g, ''));

      // Find column indices - flexible matching
      const domainNameIdx = headers.findIndex(h => h.toLowerCase().includes('domain'));
      const drIdx = headers.findIndex(h => h.toUpperCase() === 'DR');
      const daIdx = headers.findIndex(h => h.toUpperCase() === 'DA');
      const trafficIdx = headers.findIndex(h => h.toLowerCase().includes('traffic'));
      const spamScoreIdx = headers.findIndex(h => h.toLowerCase().includes('spam'));

      if (domainNameIdx === -1) {
        setUploadResult({
          success: false,
          updatedCount: 0,
          errors: ['CSV must contain a column with "Domain" in the name (e.g., "Domain Name")'],
          totalProcessed: 0
        });
        setUploadingCSV(false);
        return;
      }

      const updates = [];

      for (let i = 1; i < lines.length; i++) {
        if (!lines[i].trim()) continue;

        const values = lines[i].split(',').map(v => v.trim().replace(/"/g, ''));
        const domainName = values[domainNameIdx];

        if (!domainName) continue;

        const update: any = { domainName };

        // Only include non-empty values and valid numbers
        if (drIdx !== -1 && values[drIdx] && values[drIdx] !== 'N/A' && values[drIdx].trim() !== '') {
          const val = Number(values[drIdx]);
          if (!isNaN(val)) update.domainRating = val;
        }
        if (daIdx !== -1 && values[daIdx] && values[daIdx] !== 'N/A' && values[daIdx].trim() !== '') {
          const val = Number(values[daIdx]);
          if (!isNaN(val)) update.domainAuthority = val;
        }
        if (trafficIdx !== -1 && values[trafficIdx] && values[trafficIdx] !== 'N/A' && values[trafficIdx].trim() !== '') {
          const val = Number(values[trafficIdx]);
          if (!isNaN(val)) update.organicTraffic = val;
        }
        if (spamScoreIdx !== -1 && values[spamScoreIdx] && values[spamScoreIdx] !== 'N/A' && values[spamScoreIdx].trim() !== '') {
          const val = Number(values[spamScoreIdx]);
          if (!isNaN(val)) update.spamScore = val;
        }

        // Only add if there are fields to update beyond domain name
        if (Object.keys(update).length > 1) {
          updates.push(update);
        }
      }

      if (updates.length === 0) {
        setUploadResult({
          success: false,
          updatedCount: 0,
          errors: ['No valid updates found in CSV. Make sure you have Domain Name column and at least one metric (DR, DA, Traffic, Spam Score) with values.'],
          totalProcessed: 0
        });
        setUploadingCSV(false);
        return;
      }

      // Send bulk update to API
      const response = await fetch('/api/domains/bulk-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates })
      });

      const result = await response.json();

      if (response.ok) {
        setUploadResult({
          success: true,
          updatedCount: result.updatedCount || 0,
          errors: result.errors,
          totalProcessed: updates.length
        });
        fetchDomains();
      } else {
        setUploadResult({
          success: false,
          updatedCount: 0,
          errors: [result.error || 'Failed to update domains'],
          totalProcessed: updates.length
        });
      }
    } catch (error) {
      console.error('Error processing CSV:', error);
      setUploadResult({
        success: false,
        updatedCount: 0,
        errors: ['Error processing CSV file'],
        totalProcessed: 0
      });
    } finally {
      setUploadingCSV(false);
      // Reset file input
      event.target.value = '';
    }
  };

  return (
    <>
      {viewingOffering && (
        <OfferingModal
          domain={viewingOffering.domain}
          offering={viewingOffering.offering}
          index={viewingOffering.index}
          onClose={() => setViewingOffering(null)}
          onSave={handleSaveOffering}
          onApprove={handleApproveOffering}
          onReject={handleRejectOffering}
        />
      )}

      {editingDomain && (
        <DomainEditModal
          domain={editingDomain}
          onClose={() => setEditingDomain(null)}
          onSave={handleSaveDomain}
        />
      )}

      {/* Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-gray-900">Bulk Update Domains</h3>
              <button
                onClick={() => {
                  setShowImportModal(false);
                  setPastedData('');
                  setParsedRows([]);
                  setImportType('file');
                }}
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Import Type Selector */}
              <div className="flex gap-2 mb-4">
                <button
                  onClick={() => setImportType('file')}
                  className={`px-4 py-2 rounded-lg font-medium transition ${
                    importType === 'file'
                      ? 'bg-purple-600 text-white'
                      : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  Upload CSV File
                </button>
                <button
                  onClick={() => setImportType('paste')}
                  className={`px-4 py-2 rounded-lg font-medium transition ${
                    importType === 'paste'
                      ? 'bg-purple-600 text-white'
                      : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  Paste from Spreadsheet
                </button>
              </div>

              {importType === 'file' ? (
                <div className="border-2 border-dashed border-gray-300 rounded-lg p-8 text-center">
                  <Download className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                  <p className="text-gray-600 mb-4">Upload a CSV file with domain data</p>
                  <label className="inline-flex items-center gap-2 px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition cursor-pointer">
                    <Download className="w-4 h-4" />
                    Choose File
                    <input
                      type="file"
                      accept=".csv"
                      onChange={(e) => {
                        handleCSVUpload(e);
                        setShowImportModal(false);
                      }}
                      disabled={uploadingCSV}
                      className="hidden"
                    />
                  </label>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                    <p className="text-blue-900 text-sm font-medium mb-2">How to use:</p>
                    <ol className="text-blue-700 text-sm space-y-1 list-decimal list-inside">
                      <li>Copy data from Google Sheets or Excel in this order: <strong>Domain Name, DR, DA, Spam Score, Traffic, Country</strong></li>
                      <li>Click in the text area below and paste (Ctrl+V / Cmd+V)</li>
                      <li>Review the parsed data in the table</li>
                      <li>Click "Update Domains" to apply changes</li>
                    </ol>
                  </div>

                  <textarea
                    placeholder="Click here and paste your data from Google Sheets (Ctrl+V / Cmd+V)..."
                    onPaste={handlePaste}
                    value={pastedData}
                    onChange={(e) => setPastedData(e.target.value)}
                    className="w-full h-32 px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 text-sm font-mono"
                  />

                  {parsedRows.length > 0 && (
                    <div className="border border-gray-200 rounded-lg overflow-hidden">
                      <div className="overflow-x-auto max-h-96">
                        <table className="w-full">
                          <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
                            <tr>
                              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain Name</th>
                              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">DR</th>
                              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">DA</th>
                              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Spam Score</th>
                              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Traffic</th>
                              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Country</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {parsedRows.map((row, idx) => (
                              <tr key={idx} className="hover:bg-gray-50">
                                <td className="px-4 py-2 text-sm text-gray-900">{row.domainName}</td>
                                <td className="px-4 py-2 text-sm text-gray-600">{row.dr}</td>
                                <td className="px-4 py-2 text-sm text-gray-600">{row.da}</td>
                                <td className="px-4 py-2 text-sm text-gray-600">{row.spamScore}</td>
                                <td className="px-4 py-2 text-sm text-gray-600">{row.traffic}</td>
                                <td className="px-4 py-2 text-sm text-gray-600">{row.country}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="bg-gray-50 px-4 py-2 border-t border-gray-200">
                        <p className="text-sm text-gray-600">{parsedRows.length} row(s) ready to update</p>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {importType === 'paste' && parsedRows.length > 0 && (
              <div className="sticky bottom-0 bg-gray-50 px-6 py-4 flex items-center justify-end gap-3 border-t border-gray-200">
                <button
                  onClick={() => {
                    setShowImportModal(false);
                    setPastedData('');
                    setParsedRows([]);
                  }}
                  className="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition"
                  disabled={uploadingCSV}
                >
                  Cancel
                </button>
                <button
                  onClick={handleBulkUpdate}
                  disabled={uploadingCSV}
                  className="px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition disabled:opacity-50"
                >
                  {uploadingCSV ? 'Updating...' : 'Update Domains'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Live Categorization Progress Modal */}
      {showCategorizationModal && liveCategorizationStatus && !categorizationMinimized && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-6xl w-full h-[90vh] flex flex-col">
            <div className="flex-shrink-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Sparkles className={`w-6 h-6 text-indigo-600 ${liveCategorizationStatus.isProcessing ? 'animate-pulse' : ''}`} />
                <h3 className="text-lg font-semibold text-gray-900">
                  Auto-Categorizing Domains
                </h3>
              </div>
              <div className="flex items-center gap-2">
                {/* Stop: finishes the in-flight domains, leaves the rest pending */}
                {liveCategorizationStatus.isProcessing && (
                  <button
                    onClick={stopCategorization}
                    disabled={!!liveCategorizationStatus.stopping}
                    className="flex items-center gap-1 text-xs px-2.5 py-1 rounded border border-red-200 text-red-600 hover:bg-red-50 transition disabled:opacity-60 disabled:cursor-not-allowed"
                    title="Stop after the domains currently being processed finish"
                  >
                    <Square className="w-3.5 h-3.5" />
                    {liveCategorizationStatus.stopping ? 'Stopping…' : 'Stop'}
                  </button>
                )}
                {/* Minimize: keep categorizing in the background */}
                <button
                  onClick={() => setCategorizationMinimized(true)}
                  className="text-gray-400 hover:text-gray-600 flex items-center gap-1 text-xs px-2 py-1 rounded hover:bg-gray-100 transition"
                  title="Minimize and keep running in the background"
                >
                  <Minimize2 className="w-4 h-4" />
                  Minimize
                </button>
                {!liveCategorizationStatus.isProcessing && (
                  <button
                    onClick={() => {
                      setShowCategorizationModal(false);
                      setCategorizationMinimized(false);
                      setLiveCategorizationStatus(null);
                    }}
                    className="text-gray-400 hover:text-gray-600"
                  >
                    <X className="w-5 h-5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-hidden flex flex-col">
              {/* Progress Summary */}
              <div className="flex-shrink-0 px-6 pt-6 pb-4">
                <div className="grid grid-cols-5 gap-3">
                  <div className="bg-gray-50 rounded-lg p-3">
                    <div className="text-xs text-gray-600 mb-1">Total</div>
                    <div className="text-xl font-bold text-gray-900">{liveCategorizationStatus.domains.length}</div>
                  </div>
                  <div className="bg-yellow-50 rounded-lg p-3">
                    <div className="text-xs text-yellow-600 mb-1">Pending</div>
                    <div className="text-xl font-bold text-yellow-900">
                      {liveCategorizationStatus.domains.filter(d => d.status === 'pending').length}
                    </div>
                  </div>
                  <div className="bg-blue-50 rounded-lg p-3">
                    <div className="text-xs text-blue-600 mb-1">Processing</div>
                    <div className="text-xl font-bold text-blue-900">
                      {liveCategorizationStatus.domains.filter(d => d.status === 'processing').length}
                    </div>
                  </div>
                  <div className="bg-green-50 rounded-lg p-3">
                    <div className="text-xs text-green-600 mb-1">Success</div>
                    <div className="text-xl font-bold text-green-900">
                      {liveCategorizationStatus.domains.filter(d => d.status === 'success').length}
                    </div>
                  </div>
                  <div className="bg-red-50 rounded-lg p-3">
                    <div className="text-xs text-red-600 mb-1">Errors</div>
                    <div className="text-xl font-bold text-red-900">
                      {liveCategorizationStatus.domains.filter(d => d.status === 'error').length}
                    </div>
                  </div>
                </div>
              </div>

              {/* Scrollable Table */}
              <div className="flex-1 overflow-auto px-6 pb-6">
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  <table className="w-full">
                    <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Category</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Language</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Country</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Confidence</th>
                        <th className="px-4 py-3 text-center text-xs font-semibold text-gray-900">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {liveCategorizationStatus.domains.map((domain, idx) => (
                        <tr key={idx} className="hover:bg-gray-50">
                          <td className="px-4 py-3 text-sm">
                            {domain.status === 'pending' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-gray-100 text-gray-700">
                                <div className="w-2 h-2 rounded-full bg-gray-400"></div>
                                Pending
                              </span>
                            )}
                            {domain.status === 'processing' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-blue-100 text-blue-700">
                                <div className="w-2 h-2 rounded-full bg-blue-600 animate-pulse"></div>
                                Processing
                              </span>
                            )}
                            {domain.status === 'success' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-green-100 text-green-700">
                                <CheckCircle className="w-3 h-3" />
                                Success
                              </span>
                            )}
                            {domain.status === 'error' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-red-100 text-red-700">
                                <XCircle className="w-3 h-3" />
                                Error
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm font-medium text-gray-900">{domain.domainName}</td>
                          <td className="px-4 py-3 text-sm">
                            {domain.category ? (
                              <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-indigo-100 text-indigo-700">
                                {domain.category}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-600">{domain.language || '-'}</td>
                          <td className="px-4 py-3 text-sm text-gray-600">{domain.country || '-'}</td>
                          <td className="px-4 py-3 text-sm">
                            {domain.confidence ? (
                              <span className={`inline-flex px-2 py-0.5 text-xs font-medium rounded ${
                                domain.confidence === 'High' ? 'bg-green-100 text-green-700' :
                                domain.confidence === 'Medium' ? 'bg-yellow-100 text-yellow-700' :
                                'bg-red-100 text-red-700'
                              }`}>
                                {domain.confidence}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm">
                            {domain.status === 'success' && !domain.userAction && (
                              <div className="flex items-center justify-center gap-2">
                                <button
                                  onClick={() => handleCategorizationApprove(domain.domainId, idx)}
                                  className="p-1.5 text-green-600 hover:bg-green-50 rounded transition"
                                  title="Approve"
                                >
                                  <CheckCircle className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => handleCategorizationReject(domain.domainId, idx)}
                                  className="p-1.5 text-red-600 hover:bg-red-50 rounded transition"
                                  title="Reject"
                                >
                                  <XCircle className="w-4 h-4" />
                                </button>
                              </div>
                            )}
                            {domain.userAction === 'approved' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded bg-green-100 text-green-700">
                                <CheckCircle className="w-3 h-3" />
                                Approved
                              </span>
                            )}
                            {domain.userAction === 'rejected' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded bg-red-100 text-red-700">
                                <XCircle className="w-3 h-3" />
                                Rejected
                              </span>
                            )}
                            {(domain.status === 'pending' || domain.status === 'processing' || domain.status === 'error') && (
                              <span className="text-gray-400 text-center block">-</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {!liveCategorizationStatus.isProcessing && (
                <div className="flex-shrink-0 px-6 pb-6">
                  {liveCategorizationStatus.stopped ? (
                    <div className="text-center bg-amber-50 border border-amber-200 rounded-lg p-3">
                      <p className="text-sm text-amber-700 font-medium">
                        Stopped · {liveCategorizationStatus.domains.filter(d => d.status === 'pending').length} domain(s) left uncategorized. Processed domains kept their result.
                      </p>
                    </div>
                  ) : (
                    <div className="text-center bg-green-50 border border-green-200 rounded-lg p-3">
                      <p className="text-sm text-green-600 font-medium">✓ Categorization complete!</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Minimized categorization pill — keeps running in the background.
          If the DA pill is also minimized, sit above it so they don't overlap. */}
      {showCategorizationModal && liveCategorizationStatus && categorizationMinimized && (
        <button
          onClick={() => setCategorizationMinimized(false)}
          className={`fixed right-6 z-50 flex items-center gap-3 bg-white border border-gray-200 rounded-xl shadow-lg px-4 py-3 hover:shadow-xl transition ${
            showDaModal && daProgress && daMinimized ? 'bottom-28' : 'bottom-6'
          }`}
          title="Restore categorization window"
        >
          <Sparkles className={`w-5 h-5 text-indigo-600 ${liveCategorizationStatus.isProcessing ? 'animate-pulse' : ''}`} />
          <div className="text-left">
            <div className="text-xs font-semibold text-gray-900">
              {liveCategorizationStatus.isProcessing
                ? (liveCategorizationStatus.stopping ? 'Stopping…' : 'Categorizing…')
                : (liveCategorizationStatus.stopped ? 'Categorization stopped' : 'Categorization done')}
            </div>
            <div className="text-[11px] text-gray-500">
              {liveCategorizationStatus.domains.filter(d => d.status === 'success' || d.status === 'error').length}
              /{liveCategorizationStatus.domains.length} done
              {liveCategorizationStatus.isProcessing &&
                ` · ${liveCategorizationStatus.domains.filter(d => d.status === 'processing').length} running`}
            </div>
          </div>
          <Maximize2 className="w-4 h-4 text-gray-400" />
        </button>
      )}

      {/* Traffic Fetch Modal */}
      {/* ── DA & Spam Score sheet-update modal ── */}
      {showDaModal && daProgress && !daMinimized && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full h-[80vh] flex flex-col">
            <div className="flex-shrink-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <RefreshCw className={`w-6 h-6 text-purple-600 ${daProgress.isProcessing ? 'animate-spin' : ''}`} />
                <h3 className="text-lg font-semibold text-gray-900">
                  {daProgress.isProcessing ? 'Updating DA & Spam Score…' : 'DA & Spam Score Update'}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                {/* Minimize: keep updating in the background */}
                <button
                  onClick={() => setDaMinimized(true)}
                  className="text-gray-400 hover:text-gray-600 flex items-center gap-1 text-xs px-2 py-1 rounded hover:bg-gray-100 transition"
                  title="Minimize and keep running in the background"
                >
                  <Minimize2 className="w-4 h-4" />
                  Minimize
                </button>
                {!daProgress.isProcessing && (
                  <button
                    onClick={() => {
                      setShowDaModal(false);
                      setDaProgress(null);
                    }}
                    className="text-gray-400 hover:text-gray-600"
                  >
                    <X className="w-5 h-5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-shrink-0 px-6 py-4 border-b border-gray-100">
              <div className="grid grid-cols-4 gap-3">
                <div className="bg-gray-50 rounded-lg p-3 text-center">
                  <div className="text-xl font-bold text-gray-900">{daProgress.total}</div>
                  <div className="text-xs text-gray-500">Total</div>
                </div>
                <div className="bg-blue-50 rounded-lg p-3 text-center">
                  <div className="text-xl font-bold text-blue-600">{daProgress.processed}</div>
                  <div className="text-xs text-gray-500">Processed</div>
                </div>
                <div className="bg-green-50 rounded-lg p-3 text-center">
                  <div className="text-xl font-bold text-green-600">{daProgress.updated}</div>
                  <div className="text-xs text-gray-500">Updated</div>
                </div>
                <div className="bg-red-50 rounded-lg p-3 text-center">
                  <div className="text-xl font-bold text-red-600">{daProgress.failed}</div>
                  <div className="text-xs text-gray-500">Failed / N/A</div>
                </div>
              </div>

              {/* Progress bar */}
              {daProgress.total > 0 && (
                <div className="mt-3">
                  <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-purple-600 h-2 rounded-full transition-all"
                      style={{ width: `${Math.round((daProgress.processed / daProgress.total) * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              <p className="text-sm text-gray-600 mt-3">{daProgress.message}</p>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-4">
              {daProgress.results.length === 0 ? (
                <p className="text-sm text-gray-500 text-center py-8">
                  {daProgress.isProcessing ? 'Working…' : 'No rows needed updating.'}
                </p>
              ) : (
                <div className="space-y-1">
                  {daProgress.results.map((r, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between text-sm px-3 py-2 rounded-lg hover:bg-gray-50"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {r.status === 'success' ? (
                          <CheckCircle className="w-4 h-4 text-green-600 flex-shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                        )}
                        <span className="font-medium text-gray-900 truncate">{r.domain}</span>
                        <span className="text-gray-400 text-xs">row {r.rowNumber}</span>
                      </div>
                      <div className="text-xs text-gray-600 flex-shrink-0">
                        {r.status === 'success'
                          ? `DA ${r.da} · SS ${r.spamScore}`
                          : r.status === 'notfound'
                          ? 'No Moz data · DA 0 · SS 0'
                          : r.error || 'Error'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex-shrink-0 px-6 py-4 border-t border-gray-200 flex justify-end gap-2">
              {daProgress.isProcessing ? (
                <button
                  onClick={stopDaUpdate}
                  disabled={daStopRef.current}
                  className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 transition disabled:opacity-50"
                >
                  {daStopRef.current ? 'Stopping…' : 'Stop'}
                </button>
              ) : (
                <button
                  onClick={() => {
                    setShowDaModal(false);
                    setDaProgress(null);
                  }}
                  className="px-4 py-2 text-sm bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition"
                >
                  Close
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Minimized DA-update pill — keeps running in the background */}
      {showDaModal && daProgress && daMinimized && (
        <button
          onClick={() => setDaMinimized(false)}
          className="fixed bottom-6 right-6 z-50 flex items-center gap-3 bg-white border border-gray-200 rounded-xl shadow-lg px-4 py-3 hover:shadow-xl transition"
          title="Restore DA & Spam Score window"
        >
          <RefreshCw className={`w-5 h-5 text-purple-600 ${daProgress.isProcessing ? 'animate-spin' : ''}`} />
          <div className="text-left">
            <div className="text-xs font-semibold text-gray-900">
              {daProgress.isProcessing ? 'Updating DA & SS…' : 'DA update done'}
            </div>
            <div className="text-[11px] text-gray-500">
              {daProgress.processed}/{daProgress.total} done · ✓ {daProgress.updated} · ✗ {daProgress.failed}
            </div>
          </div>
          <Maximize2 className="w-4 h-4 text-gray-400" />
        </button>
      )}

      {showTrafficModal && trafficProgress && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full h-[80vh] flex flex-col">
            <div className="flex-shrink-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <RefreshCw className={`w-6 h-6 text-green-600 ${trafficProgress.isProcessing ? 'animate-spin' : ''}`} />
                <h3 className="text-lg font-semibold text-gray-900">
                  Fetching Domain Traffic
                </h3>
              </div>
              {!trafficProgress.isProcessing && (
                <button
                  onClick={() => {
                    setShowTrafficModal(false);
                    setTrafficProgress(null);
                  }}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            <div className="flex-1 overflow-hidden flex flex-col">
              {/* Progress Summary */}
              <div className="flex-shrink-0 px-6 pt-6 pb-4">
                <div className="grid grid-cols-4 gap-3">
                  <div className="bg-gray-50 rounded-lg p-3">
                    <div className="text-xs text-gray-600 mb-1">Total</div>
                    <div className="text-xl font-bold text-gray-900">{trafficProgress.domains.length}</div>
                  </div>
                  <div className="bg-yellow-50 rounded-lg p-3">
                    <div className="text-xs text-yellow-600 mb-1">Pending</div>
                    <div className="text-xl font-bold text-yellow-900">
                      {trafficProgress.domains.filter(d => d.status === 'pending').length}
                    </div>
                  </div>
                  <div className="bg-blue-50 rounded-lg p-3">
                    <div className="text-xs text-blue-600 mb-1">Processing</div>
                    <div className="text-xl font-bold text-blue-900">
                      {trafficProgress.domains.filter(d => d.status === 'processing').length}
                    </div>
                  </div>
                  <div className="bg-green-50 rounded-lg p-3">
                    <div className="text-xs text-green-600 mb-1">Success</div>
                    <div className="text-xl font-bold text-green-900">
                      {trafficProgress.domains.filter(d => d.status === 'success').length}
                    </div>
                  </div>
                </div>
              </div>

              {/* Scrollable Table */}
              <div className="flex-1 overflow-auto px-6 pb-6">
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  <table className="w-full">
                    <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Organic Traffic</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Country</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Error</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {trafficProgress.domains.map((domain, idx) => (
                        <tr key={idx} className="hover:bg-gray-50">
                          <td className="px-4 py-3 text-sm">
                            {domain.status === 'pending' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-gray-100 text-gray-700">
                                <div className="w-2 h-2 rounded-full bg-gray-400"></div>
                                Pending
                              </span>
                            )}
                            {domain.status === 'processing' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-blue-100 text-blue-700">
                                <div className="w-2 h-2 rounded-full bg-blue-600 animate-pulse"></div>
                                Processing
                              </span>
                            )}
                            {domain.status === 'success' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-green-100 text-green-700">
                                <CheckCircle className="w-3 h-3" />
                                Success
                              </span>
                            )}
                            {domain.status === 'error' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-red-100 text-red-700">
                                <XCircle className="w-3 h-3" />
                                Error
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm font-medium text-gray-900">{domain.domainName}</td>
                          <td className="px-4 py-3 text-sm">
                            {domain.organicTraffic !== undefined ? (
                              <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-green-100 text-green-700">
                                {domain.organicTraffic.toLocaleString()}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-700">
                            {domain.country ? (
                              <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-blue-100 text-blue-700">
                                {domain.country}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-red-600">
                            {domain.error || '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {!trafficProgress.isProcessing && (
                <div className="flex-shrink-0 px-6 pb-6">
                  <div className="text-center bg-green-50 border border-green-200 rounded-lg p-3">
                    <p className="text-sm text-green-600 font-medium">✓ Traffic fetch complete!</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sheet Update Modal */}
      {showSheetUpdateModal && sheetUpdateProgress && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-5xl w-full h-[80vh] flex flex-col">
            <div className="flex-shrink-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Download className={`w-6 h-6 text-blue-600 ${sheetUpdateProgress.isProcessing ? 'animate-pulse' : ''}`} />
                <h3 className="text-lg font-semibold text-gray-900">
                  Updating from Google Sheet
                </h3>
              </div>
              {!sheetUpdateProgress.isProcessing && (
                <button
                  onClick={() => {
                    setShowSheetUpdateModal(false);
                    setSheetUpdateProgress(null);
                  }}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            <div className="flex-1 overflow-hidden flex flex-col">
              {/* Progress Summary */}
              <div className="flex-shrink-0 px-6 pt-6 pb-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-gray-50 rounded-lg p-3">
                    <div className="text-xs text-gray-600 mb-1">Total</div>
                    <div className="text-xl font-bold text-gray-900">{sheetUpdateProgress.domains.length}</div>
                  </div>
                  <div className="bg-green-50 rounded-lg p-3">
                    <div className="text-xs text-green-600 mb-1">Updated</div>
                    <div className="text-xl font-bold text-green-900">
                      {sheetUpdateProgress.domains.filter(d => d.status === 'success').length}
                    </div>
                  </div>
                  <div className="bg-red-50 rounded-lg p-3">
                    <div className="text-xs text-red-600 mb-1">Failed</div>
                    <div className="text-xl font-bold text-red-900">
                      {sheetUpdateProgress.domains.filter(d => d.status === 'error').length}
                    </div>
                  </div>
                </div>
              </div>

              {/* Scrollable Table */}
              <div className="flex-1 overflow-auto px-6 pb-6">
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  <table className="w-full">
                    <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">DR</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">DA</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Spam Score</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Traffic</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Error</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {sheetUpdateProgress.domains.map((domain, idx) => (
                        <tr key={idx} className="hover:bg-gray-50">
                          <td className="px-4 py-3 text-sm">
                            {domain.status === 'pending' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-gray-100 text-gray-700">
                                <div className="w-2 h-2 rounded-full bg-gray-400 animate-pulse"></div>
                                Pending
                              </span>
                            )}
                            {domain.status === 'success' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-green-100 text-green-700">
                                <CheckCircle className="w-3 h-3" />
                                Success
                              </span>
                            )}
                            {domain.status === 'error' && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded bg-red-100 text-red-700">
                                <XCircle className="w-3 h-3" />
                                Error
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm font-medium text-gray-900">{domain.domainName}</td>
                          <td className="px-4 py-3 text-sm">
                            {domain.updated?.dr !== undefined && domain.updated?.dr !== null ? (
                              <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-blue-100 text-blue-700">
                                {domain.updated.dr}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm">
                            {domain.updated?.da !== undefined && domain.updated?.da !== null ? (
                              <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-blue-100 text-blue-700">
                                {domain.updated.da}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm">
                            {domain.updated?.spamScore !== undefined && domain.updated?.spamScore !== null ? (
                              <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-yellow-100 text-yellow-700">
                                {domain.updated.spamScore}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm">
                            {domain.updated?.traffic !== undefined && domain.updated?.traffic !== null ? (
                              <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-green-100 text-green-700">
                                {domain.updated.traffic.toLocaleString()}
                              </span>
                            ) : (
                              <span className="text-gray-400">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-red-600">
                            {domain.error || '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {!sheetUpdateProgress.isProcessing && (
                <div className="flex-shrink-0 px-6 pb-6">
                  <div className="text-center bg-green-50 border border-green-200 rounded-lg p-3">
                    <p className="text-sm text-green-600 font-medium">✓ Update from sheet complete!</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Categorization Result Modal */}
      {categorizationResult && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                {categorizationResult.success ? (
                  <CheckCircle className="w-6 h-6 text-green-600" />
                ) : (
                  <XCircle className="w-6 h-6 text-red-600" />
                )}
                <h3 className="text-lg font-semibold text-gray-900">
                  {categorizationResult.success ? 'Categorization Complete' : 'Categorization Failed'}
                </h3>
              </div>
              <button
                onClick={() => setCategorizationResult(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Summary Stats */}
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-blue-50 rounded-lg p-4">
                  <div className="text-sm text-blue-600 mb-1">Total Processed</div>
                  <div className="text-2xl font-bold text-blue-900">{categorizationResult.results.length}</div>
                </div>
                <div className={`rounded-lg p-4 ${categorizationResult.success ? 'bg-green-50' : 'bg-red-50'}`}>
                  <div className={`text-sm mb-1 ${categorizationResult.success ? 'text-green-600' : 'text-red-600'}`}>
                    Successfully Updated
                  </div>
                  <div className={`text-2xl font-bold ${categorizationResult.success ? 'text-green-900' : 'text-red-900'}`}>
                    {categorizationResult.updatedCount}
                  </div>
                </div>
              </div>

              {/* Results Table */}
              {categorizationResult.results.length > 0 && (
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  <div className="overflow-x-auto max-h-96">
                    <table className="w-full">
                      <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
                        <tr>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Category</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Language</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Country</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Confidence</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {categorizationResult.results.map((result, idx) => (
                          <tr key={idx} className="hover:bg-gray-50">
                            <td className="px-4 py-2 text-sm text-gray-900">{result.domainName}</td>
                            <td className="px-4 py-2 text-sm">
                              {result.suggestedCategory ? (
                                <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-indigo-100 text-indigo-700">
                                  {result.suggestedCategory}
                                </span>
                              ) : (
                                <span className="text-gray-400">N/A</span>
                              )}
                            </td>
                            <td className="px-4 py-2 text-sm text-gray-600">
                              {result.suggestedLanguage ? (
                                <span className="font-medium">{result.suggestedLanguage}</span>
                              ) : (
                                <span className="text-gray-400">N/A</span>
                              )}
                            </td>
                            <td className="px-4 py-2 text-sm text-gray-600">
                              {result.suggestedCountry ? (
                                <span className="font-medium">{result.suggestedCountry}</span>
                              ) : (
                                <span className="text-gray-400">N/A</span>
                              )}
                            </td>
                            <td className="px-4 py-2 text-sm">
                              <span className={`inline-flex px-2 py-0.5 text-xs font-medium rounded ${
                                result.confidence === 'High' ? 'bg-green-100 text-green-700' :
                                result.confidence === 'Medium' ? 'bg-yellow-100 text-yellow-700' :
                                'bg-red-100 text-red-700'
                              }`}>
                                {result.confidence}
                              </span>
                            </td>
                            <td className="px-4 py-2 text-sm text-gray-600">{result.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Errors */}
              {categorizationResult.errors && categorizationResult.errors.length > 0 && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-yellow-600 flex-shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <p className="text-yellow-900 font-medium mb-2">
                        {categorizationResult.errors.length} Warning{categorizationResult.errors.length !== 1 ? 's' : ''}
                      </p>
                      <div className="space-y-1 max-h-48 overflow-y-auto">
                        {categorizationResult.errors.map((error, idx) => (
                          <p key={idx} className="text-yellow-700 text-sm">
                            • {error}
                          </p>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="sticky bottom-0 bg-gray-50 px-6 py-4 flex items-center justify-end border-t border-gray-200">
              <button
                onClick={() => setCategorizationResult(null)}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upload Result Modal */}
      {uploadResult && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                {uploadResult.success ? (
                  <CheckCircle className="w-6 h-6 text-green-600" />
                ) : (
                  <XCircle className="w-6 h-6 text-red-600" />
                )}
                <h3 className="text-lg font-semibold text-gray-900">
                  {uploadResult.success ? 'Import Successful' : 'Import Failed'}
                </h3>
              </div>
              <button
                onClick={() => setUploadResult(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Summary Stats */}
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-blue-50 rounded-lg p-4">
                  <div className="text-sm text-blue-600 mb-1">Total Processed</div>
                  <div className="text-2xl font-bold text-blue-900">{uploadResult.totalProcessed}</div>
                </div>
                <div className={`rounded-lg p-4 ${uploadResult.success ? 'bg-green-50' : 'bg-red-50'}`}>
                  <div className={`text-sm mb-1 ${uploadResult.success ? 'text-green-600' : 'text-red-600'}`}>
                    Updated Successfully
                  </div>
                  <div className={`text-2xl font-bold ${uploadResult.success ? 'text-green-900' : 'text-red-900'}`}>
                    {uploadResult.updatedCount}
                  </div>
                </div>
              </div>

              {/* Success Message */}
              {uploadResult.success && (
                <div className="bg-green-50 border border-green-200 rounded-lg p-4">
                  <div className="flex items-start gap-3">
                    <CheckCircle className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
                    <div>
                      <p className="text-green-900 font-medium">
                        Successfully updated {uploadResult.updatedCount} domain{uploadResult.updatedCount !== 1 ? 's' : ''}
                      </p>
                      <p className="text-green-700 text-sm mt-1">
                        SEO metrics have been updated for the matched domains.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Errors */}
              {uploadResult.errors && uploadResult.errors.length > 0 && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-yellow-600 flex-shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <p className="text-yellow-900 font-medium mb-2">
                        {uploadResult.errors.length} Warning{uploadResult.errors.length !== 1 ? 's' : ''}
                      </p>
                      <div className="space-y-1 max-h-48 overflow-y-auto">
                        {uploadResult.errors.map((error, idx) => (
                          <p key={idx} className="text-yellow-700 text-sm">
                            • {error}
                          </p>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="sticky bottom-0 bg-gray-50 px-6 py-4 flex items-center justify-end border-t border-gray-200">
              <button
                onClick={() => setUploadResult(null)}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Old modal code replaced by OfferingModal component */}

      <div>
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-8">
        <h1 className="text-lg md:text-3xl font-bold text-gray-900">Domain Management</h1>
        {/* Header toolbar: one primary action (categorize), two grouped menus, a quiet refresh.
            Neutral triggers keep the row calm; the colour lives on the menu-item icons. */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={fetchDomains}
            className="flex items-center justify-center w-10 h-10 bg-white border border-gray-200 text-gray-600 rounded-lg hover:bg-gray-50 hover:text-gray-900 transition"
            title="Refresh"
            aria-label="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          {/* Pending Offerings menu: bulk approve / reject sweeps over pending offerings */}
          <div className="relative">
            <button
              onClick={() => {
                setShowPendingDropdown(!showPendingDropdown);
                setShowSheetsDropdown(false);
              }}
              className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-200 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-50 transition"
            >
              {approvingTrafficOfferings || rejectingPendingOfferings ? (
                <RefreshCw className={`w-4 h-4 animate-spin ${approvingTrafficOfferings ? 'text-green-600' : 'text-red-600'}`} />
              ) : (
                <CheckCircle className="w-4 h-4 text-gray-500" />
              )}
              {approvingTrafficOfferings
                ? approveProgress?.phase === 'approving'
                  ? `Approving ${approveProgress?.approved ?? 0}/${approveProgress?.total ?? 0}...`
                  : 'Scanning...'
                : rejectSweep
                  ? rejectSweep.phase === 'rejecting'
                    ? `Rejecting ${rejectSweep.rejected}/${rejectSweep.total}...`
                    : 'Scanning...'
                  : 'Pending Offerings'}
              <ChevronDown className="w-4 h-4 text-gray-400" />
            </button>
            {showPendingDropdown && (
              <div className="absolute right-0 mt-2 w-72 bg-white rounded-lg shadow-lg border border-gray-200 z-50 py-1">
                <button
                  onClick={() => {
                    handleApproveAllWithTraffic();
                    setShowPendingDropdown(false);
                  }}
                  disabled={approvingTrafficOfferings || rejectingPendingOfferings}
                  className="w-full flex items-start gap-3 px-4 py-2.5 text-left hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <CheckCircle className="w-4 h-4 text-green-600 mt-0.5 flex-shrink-0" />
                  <span>
                    <span className="block text-sm font-medium text-gray-900">Approve Pending (Traffic &gt; 0)</span>
                    <span className="block text-[11px] text-gray-500">Approve every pending offering whose domain has organic traffic</span>
                  </span>
                </button>
                <button
                  onClick={() => {
                    handleRejectAllNoTraffic();
                    setShowPendingDropdown(false);
                  }}
                  disabled={approvingTrafficOfferings || rejectingPendingOfferings}
                  className="w-full flex items-start gap-3 px-4 py-2.5 text-left hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <XCircle className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" />
                  <span>
                    <span className="block text-sm font-medium text-gray-900">Reject Pending (0 Traffic)</span>
                    <span className="block text-[11px] text-gray-500">0 traffic with a DA, DR or Spam score above 0, reason "No / low organic traffic"</span>
                  </span>
                </button>
                <button
                  onClick={() => {
                    handleRejectAllProhibited();
                    setShowPendingDropdown(false);
                  }}
                  disabled={approvingTrafficOfferings || rejectingPendingOfferings}
                  className="w-full flex items-start gap-3 px-4 py-2.5 text-left hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" />
                  <span>
                    <span className="block text-sm font-medium text-gray-900">Reject Pending (Prohibited Niche)</span>
                    <span className="block text-[11px] text-gray-500">Every pending offering on a flagged domain, reason "Irrelevant or prohibited niche"</span>
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Google Sheets menu: N/A Stats + Update Stats export / upload / sync */}
          <div className="relative">
            <button
              onClick={() => {
                setShowSheetsDropdown(!showSheetsDropdown);
                setShowPendingDropdown(false);
              }}
              className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-200 text-gray-700 text-sm font-medium rounded-lg hover:bg-gray-50 transition"
            >
              {uploadingCSV || syncingFromSheet || uploadingUpdateStats || syncingUpdateStatsFromSheet ? (
                <RefreshCw className="w-4 h-4 animate-spin text-orange-600" />
              ) : (
                <Upload className="w-4 h-4 text-gray-500" />
              )}
              {uploadingCSV || uploadingUpdateStats
                ? 'Uploading...'
                : syncingFromSheet || syncingUpdateStatsFromSheet
                  ? 'Syncing...'
                  : 'Google Sheets'}
              <ChevronDown className="w-4 h-4 text-gray-400" />
            </button>
            {showSheetsDropdown && (
              <div className="absolute right-0 mt-2 w-60 bg-white rounded-lg shadow-lg border border-gray-200 z-50 py-1">
                <div className="px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">N/A Stats</div>
                <button
                  onClick={() => {
                    uploadNADomainsToSheet();
                    setShowSheetsDropdown(false);
                  }}
                  disabled={uploadingCSV}
                  className="w-full flex items-center gap-2 px-4 py-2 text-left hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Upload className="w-4 h-4 text-green-600" />
                  <span className="text-sm text-gray-700">
                    {uploadingCSV ? 'Uploading...' : 'Upload N/A to Sheet'}
                  </span>
                </button>
                <button
                  onClick={() => {
                    syncNADomainsFromSheet();
                    setShowSheetsDropdown(false);
                  }}
                  disabled={syncingFromSheet}
                  className="w-full flex items-center gap-2 px-4 py-2 text-left hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RefreshCw className={`w-4 h-4 text-purple-600 ${syncingFromSheet ? 'animate-spin' : ''}`} />
                  <span className="text-sm text-gray-700">
                    {syncingFromSheet ? 'Syncing...' : 'Sync N/A from Sheet'}
                  </span>
                </button>

                <div className="my-1 border-t border-gray-100" />
                <div className="px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Update Stats</div>
                <button
                  onClick={() => {
                    uploadUpdateStatsToSheet();
                    setShowSheetsDropdown(false);
                  }}
                  disabled={uploadingUpdateStats}
                  className="w-full flex items-center gap-2 px-4 py-2 text-left hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Upload className="w-4 h-4 text-yellow-600" />
                  <span className="text-sm text-gray-700">
                    {uploadingUpdateStats ? 'Uploading...' : 'Upload to Sheet'}
                  </span>
                </button>
                <button
                  onClick={() => {
                    syncUpdateStatsFromSheet();
                    setShowSheetsDropdown(false);
                  }}
                  disabled={syncingUpdateStatsFromSheet}
                  className="w-full flex items-center gap-2 px-4 py-2 text-left hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RefreshCw className={`w-4 h-4 text-amber-600 ${syncingUpdateStatsFromSheet ? 'animate-spin' : ''}`} />
                  <span className="text-sm text-gray-700">
                    {syncingUpdateStatsFromSheet ? 'Syncing...' : 'Sync from Sheet'}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Primary: AI-categorize every uncategorized domain (no selection, no 1000 cap) */}
          <button
            onClick={handleCategorizeAllUncategorized}
            disabled={loadingUncategorizedList || !!liveCategorizationStatus?.isProcessing || stats.uncategorized === 0}
            className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 transition disabled:opacity-70 disabled:cursor-not-allowed"
            title={stats.uncategorized === 0 ? 'No uncategorized domains' : 'Run the AI categorizer over every uncategorized domain'}
          >
            {loadingUncategorizedList || liveCategorizationStatus?.isProcessing ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            {loadingUncategorizedList
              ? 'Loading...'
              : liveCategorizationStatus?.isProcessing
                ? `Categorizing ${liveCategorizationStatus.domains.filter(d => d.status === 'success' || d.status === 'error').length}/${liveCategorizationStatus.domains.length}...`
                : 'Categorize Uncategorized'}
            {!loadingUncategorizedList && !liveCategorizationStatus?.isProcessing && stats.uncategorized > 0 && (
              <span className="ml-0.5 inline-flex items-center px-1.5 py-0.5 rounded-md bg-white/20 text-[11px] font-semibold">
                {stats.uncategorized.toLocaleString()}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Approve-pending progress toast */}
      {approvingTrafficOfferings && approveProgress && (
        <div className="fixed bottom-6 right-6 z-[60] w-80 bg-white rounded-xl shadow-2xl border border-gray-200 p-4">
          <div className="flex items-center gap-2 mb-2">
            <RefreshCw className="w-4 h-4 text-green-600 animate-spin" />
            <span className="text-sm font-semibold text-gray-900">
              {approveProgress.phase === 'scanning'
                ? 'Finding pending offerings'
                : approveProgress.phase === 'checking'
                  ? 'Checking domain traffic'
                  : 'Approving offerings'}
            </span>
          </div>

          {approveProgress.phase === 'approving' ? (
            <>
              <div className="h-2 w-full rounded-full bg-gray-100 overflow-hidden mb-2">
                <div
                  className="h-full rounded-full bg-green-500 transition-all duration-300"
                  style={{
                    width: `${approveProgress.total > 0
                      ? Math.min(100, Math.round((approveProgress.approved / approveProgress.total) * 100))
                      : 0}%`
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-gray-500">
                <span>
                  {approveProgress.approved.toLocaleString()} / {approveProgress.total.toLocaleString()} offerings
                </span>
                <span className="font-semibold text-green-600">
                  {approveProgress.total > 0
                    ? Math.round((approveProgress.approved / approveProgress.total) * 100)
                    : 0}
                  %
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="h-2 w-full rounded-full bg-gray-100 overflow-hidden mb-2">
                <div className="h-full w-1/3 rounded-full bg-green-500 animate-pulse" />
              </div>
              <p className="text-xs text-gray-500">
                {approveProgress.phase === 'scanning'
                  ? `Found ${approveProgress.scanned.toLocaleString()} pending offering(s) so far...`
                  : 'Matching offerings to domains with traffic...'}
              </p>
            </>
          )}
        </div>
      )}

      {/* Stats Cards - Now Clickable Filters */}
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-4 mb-6">
        <button
          onClick={() => setFilter('all')}
          className={`bg-white rounded-lg shadow-sm p-4 border-2 transition hover:shadow-md text-left ${
            filter === 'all' ? 'border-blue-500 ring-2 ring-blue-200' : 'border-blue-200'
          }`}
        >
          <div className="text-sm text-gray-600 mb-1">Total Domains</div>
          <div className="text-2xl font-bold text-gray-900">{stats.total}</div>
        </button>
        <button
          onClick={() => setFilter('pending')}
          className={`bg-white rounded-lg shadow-sm p-4 border-2 transition hover:shadow-md text-left ${
            filter === 'pending' ? 'border-orange-500 ring-2 ring-orange-200' : 'border-gray-200'
          }`}
        >
          <div className="text-sm text-gray-600 mb-1">Pending Approval</div>
          <div className="text-2xl font-bold text-orange-600">{stats.pending}</div>
        </button>
        <button
          onClick={() => setFilter('update_requests')}
          className={`bg-white rounded-lg shadow-sm p-4 border-2 transition hover:shadow-md text-left ${
            filter === 'update_requests' ? 'border-yellow-500 ring-2 ring-yellow-200' : 'border-gray-200'
          }`}
        >
          <div className="text-sm text-gray-600 mb-1">Update Requests</div>
          <div className="text-2xl font-bold text-yellow-600">{stats.updateRequests}</div>
        </button>
        <button
          onClick={() => setFilter('rejected')}
          className={`bg-white rounded-lg shadow-sm p-4 border-2 transition hover:shadow-md text-left ${
            filter === 'rejected' ? 'border-red-500 ring-2 ring-red-200' : 'border-gray-200'
          }`}
        >
          <div className="text-sm text-gray-600 mb-1">Rejected</div>
          <div className="text-2xl font-bold text-red-600">{stats.rejected}</div>
        </button>
        <button
          onClick={() => setFilter('prohibited')}
          title="Domains detected as a restricted niche (gambling, adult, CBD, alcohol, vaping, pharma, weapons). Review and reject."
          className={`rounded-lg shadow-sm p-4 border-2 transition hover:shadow-md text-left ${
            filter === 'prohibited' ? 'bg-red-50 border-red-500 ring-2 ring-red-200' : 'bg-white border-red-200'
          }`}
        >
          <div className="text-sm text-red-700 mb-1 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" />
            Prohibited Niche
          </div>
          <div className="text-2xl font-bold text-red-600">{stats.prohibited}</div>
        </button>
        <button
          onClick={() => {
            setShowUncategorized(!showUncategorized);
            setPage(1);
          }}
          className={`bg-white rounded-lg shadow-sm p-4 border-2 transition hover:shadow-md text-left ${
            showUncategorized ? 'border-yellow-500 ring-2 ring-yellow-200' : 'border-gray-200'
          }`}
        >
          <div className="text-sm text-gray-600 mb-1">Uncategorized</div>
          <div className="text-2xl font-bold text-yellow-600">{stats.uncategorized}</div>
        </button>
      </div>

      {/* Search on left, bulk operations on right */}
      <div className="mb-6 flex items-center justify-between gap-4">
        {/* Left side: Search only */}
        <div className="relative w-80">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            placeholder="Search domains (press Enter)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setPage(1); // Reset to page 1 on search
                fetchDomains();
              }
            }}
            className="w-full pl-10 pr-4 py-2 text-sm border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
          />
        </div>

        {/* Right side: All buttons */}
        <div className="flex items-center gap-2">
          {/* Standalone: fill empty DA/SS rows in the sheet (not tied to selection) */}
          <button
            onClick={handleUpdateDaFromSheet}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 text-white text-xs font-medium rounded-lg hover:bg-purple-700 transition"
            title="Fetch DA & Spam Score (Moz data via RapidAPI) and fill empty rows in the Google Sheet"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Get DA &amp; Spam Score
          </button>

          {selectedDomains.size > 0 && (
            <>
              <span className="text-xs text-gray-600 font-medium">
                {selectedDomains.size} selected
              </span>

              {/* Approve Dropdown */}
              <div className="relative">
                <button
                  onClick={() => setShowApproveDropdown(!showApproveDropdown)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-green-600 text-white text-xs font-medium rounded-lg hover:bg-green-700 transition"
                >
                  <CheckCircle className="w-3.5 h-3.5" />
                  Approve
                  <ChevronDown className="w-3 h-3" />
                </button>
                {showApproveDropdown && (
                  <div className="absolute top-full mt-1 left-0 bg-white border border-gray-200 rounded-lg shadow-lg z-10 min-w-[180px]">
                    <button
                      onClick={() => {
                        handleBulkApprovePending();
                        setShowApproveDropdown(false);
                      }}
                      className="w-full text-left px-4 py-2 text-xs hover:bg-gray-50 transition first:rounded-t-lg"
                    >
                      <div className="font-medium text-gray-900">Pending Only</div>
                      <div className="text-gray-500 text-[10px]">Approve only pending offerings</div>
                    </button>
                    <button
                      onClick={() => {
                        handleBulkApproveAll();
                        setShowApproveDropdown(false);
                      }}
                      className="w-full text-left px-4 py-2 text-xs hover:bg-gray-50 transition border-t border-gray-100 last:rounded-b-lg"
                    >
                      <div className="font-medium text-gray-900">All Offerings</div>
                      <div className="text-gray-500 text-[10px]">Approve all (override rejected)</div>
                    </button>
                  </div>
                )}
              </div>

              {/* Reject Dropdown */}
              <div className="relative">
                <button
                  onClick={() => setShowRejectDropdown(!showRejectDropdown)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600 text-white text-xs font-medium rounded-lg hover:bg-red-700 transition"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Reject
                  <ChevronDown className="w-3 h-3" />
                </button>
                {showRejectDropdown && (
                  <div className="absolute top-full mt-1 left-0 bg-white border border-gray-200 rounded-lg shadow-lg z-10 min-w-[180px]">
                    <button
                      onClick={() => {
                        handleBulkRejectPending();
                        setShowRejectDropdown(false);
                      }}
                      className="w-full text-left px-4 py-2 text-xs hover:bg-gray-50 transition first:rounded-t-lg"
                    >
                      <div className="font-medium text-gray-900">Pending Only</div>
                      <div className="text-gray-500 text-[10px]">Reject only pending offerings</div>
                    </button>
                    <button
                      onClick={() => {
                        handleBulkRejectAll();
                        setShowRejectDropdown(false);
                      }}
                      className="w-full text-left px-4 py-2 text-xs hover:bg-gray-50 transition border-t border-gray-100 last:rounded-b-lg"
                    >
                      <div className="font-medium text-gray-900">All Offerings</div>
                      <div className="text-gray-500 text-[10px]">Reject all (override approved)</div>
                    </button>
                  </div>
                )}
              </div>
              <button
                onClick={exportToCSV}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-600 text-white text-xs font-medium rounded-lg hover:bg-gray-700 transition"
              >
                <Download className="w-3.5 h-3.5" />
                Export
              </button>

              {/* More Actions Dropdown */}
              <div className="relative">
                <button
                  onClick={() => setShowMoreActionsDropdown(!showMoreActionsDropdown)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 text-white text-xs font-medium rounded-lg hover:bg-indigo-700 transition"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  More Actions
                  <ChevronDown className="w-3 h-3" />
                </button>
                {showMoreActionsDropdown && (
                  <div className="absolute top-full mt-1 right-0 bg-white border border-gray-200 rounded-lg shadow-lg z-10 min-w-[200px]">
                    <button
                      onClick={() => {
                        handleAutoCategorize();
                        setShowMoreActionsDropdown(false);
                      }}
                      className="w-full text-left px-4 py-2.5 text-xs hover:bg-gray-50 transition first:rounded-t-lg flex items-center gap-2"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                      <div>
                        <div className="font-medium text-gray-900">Auto-Categorize</div>
                        <div className="text-gray-500 text-[10px]">Use AI to categorize domains</div>
                      </div>
                    </button>
                    <button
                      onClick={() => {
                        handleGetTraffic();
                        setShowMoreActionsDropdown(false);
                      }}
                      className="w-full text-left px-4 py-2.5 text-xs hover:bg-gray-50 transition border-t border-gray-100 flex items-center gap-2"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-green-600" />
                      <div>
                        <div className="font-medium text-gray-900">Get Traffic</div>
                        <div className="text-gray-500 text-[10px]">Fetch from DataForSEO API</div>
                      </div>
                    </button>
                    <button
                      onClick={() => {
                        handleUpdateFromSheet();
                        setShowMoreActionsDropdown(false);
                      }}
                      className="w-full text-left px-4 py-2.5 text-xs hover:bg-gray-50 transition border-t border-gray-100 last:rounded-b-lg flex items-center gap-2"
                    >
                      <Download className="w-3.5 h-3.5 text-blue-600" />
                      <div>
                        <div className="font-medium text-gray-900">Update from Sheet</div>
                        <div className="text-gray-500 text-[10px]">Sync DR, DA, SS from Google Sheet</div>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
          <button
            onClick={() => {
              setShowImportModal(true);
              setImportType('paste');
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 text-white text-xs font-medium rounded-lg hover:bg-purple-700 transition"
          >
            <Download className="w-3.5 h-3.5" />
            Bulk Update
          </button>
        </div>
      </div>

      {/* Domains Table */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-visible">
        {loading ? (
          <div className="p-12 text-center text-gray-500">
            Loading...
          </div>
        ) : getFilteredDomains().length === 0 ? (
          <div className="p-12 text-center text-gray-500">
            No domains found
          </div>
        ) : (
          <>
            {/* Selection Info Banner */}
            {selectedDomains.size > 0 && selectedDomains.size < pagination.total && (
              <div className="bg-blue-50 border-b border-blue-200 px-4 py-2 flex items-center justify-between">
                <div className="text-sm text-blue-800">
                  <span className="font-semibold">{selectedDomains.size}</span> domain(s) selected on this page.
                </div>
                <button
                  onClick={selectAllDomainsInFilter}
                  className="text-sm text-blue-600 hover:text-blue-800 font-semibold underline"
                >
                  Select all {pagination.total} domains
                </button>
              </div>
            )}
            {selectedDomains.size === pagination.total && pagination.total > getFilteredDomains().length && (
              <div className="bg-blue-50 border-b border-blue-200 px-4 py-2 flex items-center justify-between">
                <div className="text-sm text-blue-800">
                  <span className="font-semibold">All {pagination.total} domains</span> are selected.
                </div>
                <button
                  onClick={clearSelection}
                  className="text-sm text-blue-600 hover:text-blue-800 font-semibold underline"
                >
                  Clear selection
                </button>
              </div>
            )}

            {/* Table Header */}
            <div className="bg-gray-50 border-b border-gray-200 px-4 py-3">
              <div className="flex items-center">
                {/* Select All Checkbox */}
                <div className="flex-shrink-0 mr-3">
                  <input
                    type="checkbox"
                    checked={getFilteredDomains().length > 0 && selectedDomains.size === getFilteredDomains().length}
                    onChange={toggleSelectAll}
                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                  />
                </div>

                {/* Domain Name */}
                <div className="w-64 flex-shrink-0">
                  <span className="text-xs font-semibold text-gray-900 uppercase">Domain Name</span>
                </div>

                {/* Stats - Centered */}
                <div className="flex-1 flex items-center justify-center gap-8">
                  <div className="text-center w-16">
                    <span className="text-xs font-semibold text-gray-900 uppercase">DR</span>
                  </div>
                  <div className="text-center w-16">
                    <span className="text-xs font-semibold text-gray-900 uppercase">DA</span>
                  </div>
                  <div className="text-center w-20">
                    <span className="text-xs font-semibold text-gray-900 uppercase">Traffic</span>
                  </div>
                  <div className="text-center w-16">
                    <span className="text-xs font-semibold text-gray-900 uppercase">SS</span>
                  </div>
                </div>

                {/* Publishers */}
                <div className="flex-shrink-0 text-center" style={{ minWidth: '200px' }}>
                  <span className="text-xs font-semibold text-gray-900 uppercase">Publishers</span>
                </div>

                {/* Actions */}
                <div className="flex-shrink-0 text-center" style={{ minWidth: '120px' }}>
                  <span className="text-xs font-semibold text-gray-900 uppercase">Actions</span>
                </div>
              </div>
            </div>

            {/* Table Body */}
            <div className="divide-y divide-gray-200 overflow-visible">
              {getFilteredDomains().map((domain) => (
            <div key={domain._id}>
              {/* Domain Row (flagged prohibited-niche domains are marked red for moderators) */}
              <div className={`p-4 transition ${domain.prohibitedNiche ? 'bg-red-50 hover:bg-red-100 border-l-4 border-red-500' : 'hover:bg-gray-50'}`}>
                <div className="flex items-center">
                  {/* Checkbox */}
                  <div className="flex-shrink-0 mr-3">
                    <input
                      type="checkbox"
                      checked={selectedDomains.has(domain._id)}
                      onChange={() => toggleSelectDomain(domain._id)}
                      className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                    />
                  </div>

                  {/* Domain Name and Category */}
                  <div className="w-64 flex-shrink-0">
                    <h3 className={`text-base font-semibold ${domain.prohibitedNiche ? 'text-red-700' : 'text-gray-900'}`}>{domain.domainName}</h3>
                    <div className="flex flex-wrap items-center gap-1 mt-1">
                      <span className="inline-flex px-2 py-0.5 text-xs font-medium rounded bg-gray-100 text-gray-700">
                        {domain.domain_categories?.name || 'Uncategorized'}
                      </span>
                      {domain.prohibitedNiche && (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded bg-red-600 text-white cursor-help"
                          title={`${domain.prohibitedNicheReason || 'Detected as a restricted niche'}${domain.prohibitedNicheSource ? ` (source: ${domain.prohibitedNicheSource})` : ''}`}
                        >
                          <AlertTriangle className="w-3 h-3" />
                          Prohibited: {prohibitedNicheLabel(domain.prohibitedNiche) || domain.prohibitedNiche}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Stats - Centered */}
                  <div className="flex-1 flex items-center justify-center gap-8">
                    {/* DR */}
                    <div className="text-center w-16">
                      <div className="text-base font-bold text-blue-600">{domain.domainRating || 'N/A'}</div>
                    </div>

                    {/* DA */}
                    <div className="text-center w-16">
                      <div className="text-base font-bold text-blue-600">{domain.domainAuthority || 'N/A'}</div>
                    </div>

                    {/* Traffic */}
                    <div className="text-center w-20">
                      <div className="text-base font-bold text-green-600">{domain.organicTraffic || 'N/A'}</div>
                    </div>

                    {/* SS */}
                    <div className="text-center w-16">
                      <div className="text-base font-bold text-gray-900">
                        {domain.spamScore || 'N/A'}
                      </div>
                    </div>
                  </div>

                  {/* Publisher Buttons - Right Side with Carousel */}
                  <div className="flex items-center gap-1 flex-shrink-0 justify-center" style={{ minWidth: '200px' }}>
                    {(() => {
                      const currentPage = publisherPages[domain._id] || 0;
                      const itemsPerPage = 2;
                      const totalPages = Math.ceil(domain.publisherOfferings.length / itemsPerPage);
                      const startIndex = currentPage * itemsPerPage;
                      const endIndex = startIndex + itemsPerPage;
                      const visibleOfferings = domain.publisherOfferings.slice(startIndex, endIndex);

                      return (
                        <>
                          {/* Previous Button */}
                          {domain.publisherOfferings.length > itemsPerPage && (
                            <button
                              onClick={() => setPublisherPages(prev => ({
                                ...prev,
                                [domain._id]: currentPage > 0 ? currentPage - 1 : totalPages - 1
                              }))}
                              className="p-1 text-gray-600 hover:bg-gray-100 rounded transition"
                              title="Previous"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                          )}

                          {/* Publishers */}
                          <div className="flex items-center gap-2">
                            {visibleOfferings.map((offering, visibleIndex) => {
                              const index = startIndex + visibleIndex;
                              const isOwner = offering.domainType === 'owner';
                              const isReseller = offering.domainType === 'reseller';

                              // Count owners and resellers separately
                              const ownerCount = domain.publisherOfferings
                                .slice(0, index)
                                .filter(o => o.domainType === 'owner').length + 1;
                              const resellerCount = domain.publisherOfferings
                                .slice(0, index)
                                .filter(o => o.domainType === 'reseller').length + 1;

                              let statusColor = '';
                              if (isOwner) {
                                statusColor = offering.adminApproved === true ? 'bg-blue-600 hover:bg-blue-700' :
                                             offering.adminApproved === false ? 'bg-red-500 hover:bg-red-600' :
                                             'bg-yellow-500 hover:bg-yellow-600';
                              } else if (isReseller) {
                                statusColor = offering.adminApproved === true ? 'bg-purple-600 hover:bg-purple-700' :
                                             offering.adminApproved === false ? 'bg-red-500 hover:bg-red-600' :
                                             'bg-yellow-500 hover:bg-yellow-600';
                              } else {
                                statusColor = offering.adminApproved === true ? 'bg-green-500 hover:bg-green-600' :
                                             offering.adminApproved === false ? 'bg-red-500 hover:bg-red-600' :
                                             'bg-yellow-500 hover:bg-yellow-600';
                              }

                              const Icon = isOwner ? Crown : isReseller ? Users : User;
                              const prefix = isOwner ? 'O' : isReseller ? 'R' : 'P';
                              const number = isOwner ? ownerCount : isReseller ? resellerCount : index + 1;

                              const isHovered = hoveredOffering?.domainId === domain._id && hoveredOffering?.index === index;

                              return (
                                <div key={`pub-${index}`} className="relative">
                                  <button
                                    onClick={() => setViewingOffering({ domain, offering, index })}
                                    onMouseEnter={() => setHoveredOffering({ domainId: domain._id, index })}
                                    onMouseLeave={() => setHoveredOffering(null)}
                                    className={`flex items-center gap-1 px-2.5 py-1.5 ${statusColor} text-white text-xs font-medium rounded-lg transition`}
                                  >
                                    <Icon className="w-3.5 h-3.5" />
                                    {prefix}{number}
                                  </button>

                                  {/* Tooltip */}
                                  {isHovered && (
                                    <div className="absolute z-50 bottom-full mb-2 left-1/2 transform -translate-x-1/2 bg-gray-900 text-white text-xs rounded-lg shadow-lg p-3 w-64 pointer-events-none">
                                      <div className="space-y-1.5">
                                        <div className="font-semibold text-sm border-b border-gray-700 pb-1.5 mb-1.5">
                                          {offering.domainType === 'owner' ? 'Owner' : offering.domainType === 'reseller' ? 'Reseller' : 'Publisher'}
                                        </div>
                                        <div>
                                          <span className="text-gray-400">Name:</span> {offering.publisherName || 'N/A'}
                                        </div>
                                        <div>
                                          <span className="text-gray-400">Email:</span> {offering.publisherEmail || 'N/A'}
                                        </div>
                                        {offering.guestPostEnabled && (
                                          <div>
                                            <span className="text-gray-400">Guest Post:</span> ${offering.guestPostPrice || 'N/A'}
                                          </div>
                                        )}
                                        {offering.linkInsertionEnabled && (
                                          <div>
                                            <span className="text-gray-400">Link Insertion:</span> ${offering.linkInsertionPrice || 'N/A'}
                                          </div>
                                        )}
                                        {offering.contentWritingEnabled && (
                                          <div>
                                            <span className="text-gray-400">Content Writing:</span> ${offering.contentWritingPrice || 'N/A'}
                                          </div>
                                        )}
                                        <div>
                                          <span className="text-gray-400">Status:</span>{' '}
                                          <span className={offering.adminApproved === true ? 'text-green-400' : offering.adminApproved === false ? 'text-red-400' : 'text-yellow-400'}>
                                            {offering.adminApproved === true ? 'Approved' : offering.adminApproved === false ? 'Rejected' : 'Pending'}
                                          </span>
                                        </div>
                                      </div>
                                      {/* Arrow */}
                                      <div className="absolute top-full left-1/2 transform -translate-x-1/2 w-0 h-0 border-l-4 border-r-4 border-t-4 border-transparent border-t-gray-900"></div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {/* Next Button */}
                          {domain.publisherOfferings.length > itemsPerPage && (
                            <button
                              onClick={() => setPublisherPages(prev => ({
                                ...prev,
                                [domain._id]: currentPage < totalPages - 1 ? currentPage + 1 : 0
                              }))}
                              className="p-1 text-gray-600 hover:bg-gray-100 rounded transition"
                              title="Next"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex items-center gap-1 flex-shrink-0 justify-center" style={{ minWidth: '120px' }}>
                    <button
                      onClick={() => setEditingSEO(editingSEO === domain._id ? null : domain._id)}
                      className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition"
                      title="Update SEO Metrics"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDelete(domain._id)}
                      className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition"
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setEditingDomain(domain)}
                      className="p-2 text-purple-600 hover:bg-purple-50 rounded-lg transition"
                      title="Edit Domain"
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* SEO Metrics Editor */}
                {editingSEO === domain._id && (
                  <div className="mt-4 p-4 bg-gray-50 rounded-lg">
                    <h4 className="text-sm font-semibold text-gray-900 mb-3">Update SEO Metrics</h4>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <input
                        type="number"
                        placeholder={`DR (${domain.domainRating || 'N/A'})`}
                        value={seoMetrics.domainRating}
                        onChange={(e) => setSeoMetrics({ ...seoMetrics, domainRating: e.target.value })}
                        className="px-3 py-2 text-sm border border-gray-300 rounded-lg"
                      />
                      <input
                        type="number"
                        placeholder={`DA (${domain.domainAuthority || 'N/A'})`}
                        value={seoMetrics.domainAuthority}
                        onChange={(e) => setSeoMetrics({ ...seoMetrics, domainAuthority: e.target.value })}
                        className="px-3 py-2 text-sm border border-gray-300 rounded-lg"
                      />
                      <input
                        type="number"
                        placeholder={`SS (${domain.spamScore || 'N/A'})`}
                        value={seoMetrics.spamScore}
                        onChange={(e) => setSeoMetrics({ ...seoMetrics, spamScore: e.target.value })}
                        className="px-3 py-2 text-sm border border-gray-300 rounded-lg"
                      />
                      <input
                        type="number"
                        placeholder={`Traffic (${domain.organicTraffic || 'N/A'})`}
                        value={seoMetrics.organicTraffic}
                        onChange={(e) => setSeoMetrics({ ...seoMetrics, organicTraffic: e.target.value })}
                        className="px-3 py-2 text-sm border border-gray-300 rounded-lg"
                      />
                    </div>
                    <div className="flex gap-2 mt-3">
                      <button
                        onClick={() => handleUpdateSEO(domain._id)}
                        className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                      >
                        Update
                      </button>
                      <button
                        onClick={() => {
                          setEditingSEO(null);
                          setSeoMetrics({ domainRating: '', domainAuthority: '', spamScore: '', organicTraffic: '' });
                        }}
                        className="px-4 py-2 text-sm bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ))}
            </div>
          </>
        )}
      </div>

      {/* Pagination */}
      {!loading && pagination.totalPages > 1 && (
        <div className="mt-6 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="text-sm text-gray-600">
              Showing {((pagination.page - 1) * pagination.limit) + 1} to {Math.min(pagination.page * pagination.limit, pagination.total)} of {pagination.total} domains
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600">Rows per page:</span>
              <select
                value={pagination.limit}
                onChange={(e) => {
                  const newLimit = parseInt(e.target.value);
                  setPagination(prev => ({ ...prev, limit: newLimit }));
                  setPage(1);
                }}
                className="pl-3 pr-8 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 transition appearance-none bg-white"
                style={{ backgroundImage: "url(\"data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 20 20'%3e%3cpath stroke='%236b7280' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.5' d='M6 8l4 4 4-4'/%3e%3c/svg%3e\")", backgroundPosition: "right 0.5rem center", backgroundRepeat: "no-repeat", backgroundSize: "1.5em 1.5em" }}
              >
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={150}>150</option>
                <option value={200}>200</option>
                <option value={pagination.total}>Show All ({pagination.total})</option>
              </select>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={pagination.page === 1}
              className="flex items-center gap-1 px-3 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition"
            >
              <ChevronLeft className="w-4 h-4" />
              Previous
            </button>

            <div className="flex items-center gap-1">
              {Array.from({ length: Math.min(5, pagination.totalPages) }, (_, i) => {
                let pageNum;
                if (pagination.totalPages <= 5) {
                  pageNum = i + 1;
                } else if (pagination.page <= 3) {
                  pageNum = i + 1;
                } else if (pagination.page >= pagination.totalPages - 2) {
                  pageNum = pagination.totalPages - 4 + i;
                } else {
                  pageNum = pagination.page - 2 + i;
                }

                return (
                  <button
                    key={pageNum}
                    onClick={() => setPage(pageNum)}
                    className={`px-3 py-2 text-sm rounded-lg transition ${
                      pagination.page === pageNum
                        ? 'bg-blue-600 text-white font-medium'
                        : 'border border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    {pageNum}
                  </button>
                );
              })}
            </div>

            <button
              onClick={() => setPage(p => Math.min(pagination.totalPages, p + 1))}
              disabled={pagination.page === pagination.totalPages}
              className="flex items-center gap-1 px-3 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmModal.isOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-3">{confirmModal.title}</h3>
            <p className="text-gray-600 mb-6">{confirmModal.message}</p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setConfirmModal({ ...confirmModal, isOpen: false })}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition"
              >
                {confirmModal.cancelText || 'Cancel'}
              </button>
              <button
                onClick={() => {
                  confirmModal.onConfirm();
                  setConfirmModal({ ...confirmModal, isOpen: false });
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition"
              >
                {confirmModal.confirmText || 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sheet Update Confirmation Modal with Checkboxes */}
      {showSheetUpdateConfirmModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-3">Update from Google Sheet</h3>
            <p className="text-gray-600 mb-4">
              Select which fields you want to update for {domains.filter(d => selectedDomains.has(d._id)).length} selected domain(s):
            </p>

            {/* Checkboxes for fields */}
            <div className="space-y-3 mb-6">
              <label className="flex items-center gap-3 p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sheetUpdateFields.dr}
                  onChange={(e) => setSheetUpdateFields({ ...sheetUpdateFields, dr: e.target.checked })}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <div className="flex-1">
                  <div className="font-medium text-gray-900">Domain Rating (DR)</div>
                  <div className="text-xs text-gray-500">Update DR from sheet</div>
                </div>
              </label>

              <label className="flex items-center gap-3 p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sheetUpdateFields.da}
                  onChange={(e) => setSheetUpdateFields({ ...sheetUpdateFields, da: e.target.checked })}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <div className="flex-1">
                  <div className="font-medium text-gray-900">Domain Authority (DA)</div>
                  <div className="text-xs text-gray-500">Update DA from sheet</div>
                </div>
              </label>

              <label className="flex items-center gap-3 p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sheetUpdateFields.spamScore}
                  onChange={(e) => setSheetUpdateFields({ ...sheetUpdateFields, spamScore: e.target.checked })}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <div className="flex-1">
                  <div className="font-medium text-gray-900">Spam Score</div>
                  <div className="text-xs text-gray-500">Update spam score from sheet</div>
                </div>
              </label>

              <label className="flex items-center gap-3 p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sheetUpdateFields.traffic}
                  onChange={(e) => setSheetUpdateFields({ ...sheetUpdateFields, traffic: e.target.checked })}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <div className="flex-1">
                  <div className="font-medium text-gray-900">Traffic</div>
                  <div className="text-xs text-gray-500">Update organic traffic from sheet</div>
                </div>
              </label>
            </div>

            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowSheetUpdateConfirmModal(false)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition"
              >
                Cancel
              </button>
              <button
                onClick={confirmSheetUpdate}
                disabled={!sheetUpdateFields.dr && !sheetUpdateFields.da && !sheetUpdateFields.spamScore && !sheetUpdateFields.traffic}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition disabled:bg-gray-400 disabled:cursor-not-allowed"
              >
                Update from Sheet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Input Modal */}
      {inputModal.isOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-3">{inputModal.title}</h3>
            <p className="text-gray-600 mb-4">{inputModal.message}</p>
            {inputModal.quickReasons && inputModal.quickReasons.length > 0 && (
              <div className="mb-4">
                <p className="text-xs font-medium text-gray-500 mb-2">Quick reasons</p>
                <div className="flex flex-wrap gap-2">
                  {inputModal.quickReasons.map((reason) => (
                    <button
                      key={reason}
                      type="button"
                      onClick={() => {
                        const input = document.getElementById('modal-input') as HTMLInputElement;
                        if (input) {
                          input.value = reason;
                          input.focus();
                        }
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-gray-700 bg-gray-100 border border-gray-200 rounded-full hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 transition"
                    >
                      {reason}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <input
              type="text"
              id="modal-input"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 mb-6"
              placeholder={inputModal.placeholder}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const value = (e.target as HTMLInputElement).value;
                  inputModal.onConfirm(value);
                  setInputModal({ ...inputModal, isOpen: false });
                }
              }}
              autoFocus
            />
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setInputModal({ ...inputModal, isOpen: false })}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  const input = document.getElementById('modal-input') as HTMLInputElement;
                  const value = input?.value || '';
                  inputModal.onConfirm(value);
                  setInputModal({ ...inputModal, isOpen: false });
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition"
              >
                Submit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Alert Modal */}
      {alertModal.isOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full p-6 max-h-[80vh] flex flex-col">
            <div className="flex items-start gap-3 mb-4">
              {alertModal.type === 'success' && (
                <CheckCircle className="w-6 h-6 text-green-600 flex-shrink-0" />
              )}
              {alertModal.type === 'error' && (
                <XCircle className="w-6 h-6 text-red-600 flex-shrink-0" />
              )}
              {alertModal.type === 'info' && (
                <AlertCircle className="w-6 h-6 text-blue-600 flex-shrink-0" />
              )}
              <div className="flex-1">
                <h3 className="text-lg font-semibold text-gray-900 mb-1">{alertModal.title}</h3>
                <p className="text-gray-600">{alertModal.message}</p>
              </div>
            </div>

            {alertModal.details && alertModal.details.length > 0 && (
              <div className="mb-4 flex-1 overflow-hidden flex flex-col">
                <h4 className="text-sm font-semibold text-gray-700 mb-2">Updated Domains:</h4>
                <div className="border border-gray-200 rounded-lg overflow-y-auto flex-1 bg-gray-50">
                  <div className="divide-y divide-gray-200">
                    {alertModal.details.map((detail, index) => (
                      <div key={index} className="px-4 py-2.5 hover:bg-blue-50 transition-colors duration-150 flex items-center justify-between bg-white">
                        <span className="font-semibold text-gray-900 text-sm">{detail.domain}</span>
                        <span className="text-xs text-gray-500 font-medium bg-gray-100 px-3 py-1 rounded-full">{detail.stats}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                onClick={() => setAlertModal({ ...alertModal, isOpen: false })}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
}
