'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import PartnerApiDrawer from '@/components/PartnerApiDrawer';
import CryptoPayoutWalletCard from '@/components/CryptoPayoutWalletCard';
import { PublisherLedgerCard } from '@/components/PublisherLedgerDrawer';
import { ArrowLeft, User, Mail, Calendar, Link as LinkIcon, Target, Globe, ShoppingCart, DollarSign, CreditCard, Package, ExternalLink, Edit, Trash2, CheckCircle, XCircle, MessageCircle, Send, Ban, X, KeyRound } from 'lucide-react';

interface LinkData {
  _id: string;
  url: string;
  disabled: boolean;
  createdAt: string;
  stats?: any;
  indexedStats?: any;
  projectId: string;
  projects?: { name: string };
}

interface KeywordData {
  _id: string;
  keyword: string;
  disabled: boolean;
  createdAt: string;
  projectId: string;
  projects?: { name: string };
}

interface ProjectData {
  _id: string;
  name: string;
  website?: string;
  disabled: boolean;
  disabledLastActive: boolean;
  createdAt: string;
  workspaceId: string;
  workspaces?: { name: string };
}

interface OrderData {
  _id: string;
  planName: string;
  status: string;
  unitPrice: string;
  currency: string;
  nextBillDate?: string;
  createdAt: string;
}

interface MarketplaceOrderData {
  _id: string;
  totalPrice: string;
  platformFee: string;
  publisherEarnings: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  serviceType: string;
  domainId: string;
  domains?: { domainName: string };
  buyerId?: string;
  users?: { fullName: string };
  orderType?: string;
}

interface DomainData {
  _id: string;
  domainName: string;
  verificationStatus: string;
  createdAt: string;
  publisherOfferings: any[];
  categoryId?: string;
  domain_categories?: { name: string };
}

interface UserDetails {
  user: {
    _id: string;
    fullName: string;
    email: string;
    isEmailVerified: boolean;
    isSuspended?: boolean;
    verifiedPublisherAt?: string | null;
    googleId?: string;
    twitterId?: string;
    createdAt: string;
    lastActive?: string;
    UTM?: {
      utm_source?: string;
      utm_medium?: string;
      utm_campaign?: string;
      utm_term?: string;
      utm_content?: string;
      utm_id?: string;
      // Ad platform tracking
      gclid?: string;
      gbraid?: string;
      wbraid?: string;
      gad_source?: string;
      gad_campaignid?: string;
      fbclid?: string;
      ttclid?: string;
      twclid?: string;
      msclkid?: string;
      li_fat_id?: string;
      ref?: string;
      referrer?: string;
    } | null;
    contactDetails?: {
      type: string;
      value: string;
      updatedAt: string;
    } | null;
  };
  stats: {
    totalLinks: number;
    activeLinks: number;
    disabledLinks: number;
    totalKeywords: number;
    activeKeywords: number;
    disabledKeywords: number;
    totalProjects: number;
    activeProjects: number;
    totalWorkspaces: number;
  };
  subscription?: {
    planName: string;
    status: string;
    unitPrice: string;
    currency: string;
    nextBillDate?: string;
    createdAt: string;
  };
  marketplace: {
    totalOrders: number;
    completedOrders: number;
    totalSpent: number;
    totalDomains: number;
    verifiedDomains: number;
    totalEarnings: number;
  };
  links: LinkData[];
  keywords: KeywordData[];
  projects: ProjectData[];
  subscriptionHistory: OrderData[];
  marketplaceOrdersBuyer: MarketplaceOrderData[];
  marketplaceOrdersPublisher: MarketplaceOrderData[];
  domains: DomainData[];
}

export default function UserDetailsPage() {
  const params = useParams();
  const router = useRouter();
  const userId = params.id as string;
  const [details, setDetails] = useState<UserDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('links');
  const [editingLink, setEditingLink] = useState<LinkData | null>(null);
  const [linkFormData, setLinkFormData] = useState({
    url: '',
    disabled: false,
    projectId: ''
  });
  const [editingKeyword, setEditingKeyword] = useState<KeywordData | null>(null);
  const [keywordFormData, setKeywordFormData] = useState({
    keyword: '',
    disabled: false,
    projectId: ''
  });
  const [editingProject, setEditingProject] = useState<ProjectData | null>(null);
  const [projectFormData, setProjectFormData] = useState({
    name: '',
    disabled: false,
    disabledLastActive: false,
  });
  const [showContactModal, setShowContactModal] = useState(false);
  const [suspendModal, setSuspendModal] = useState<{ open: boolean; userName: string } | null>(null);
  const [suspensionReason, setSuspensionReason] = useState('');
  const [suspending, setSuspending] = useState(false);
  const [unsuspendModal, setUnsuspendModal] = useState<{ open: boolean; userName: string } | null>(null);
  const [unsuspending, setUnsuspending] = useState(false);
  // Partner API access (per-user toggle, super_admin only)
  const [apiAccess, setApiAccess] = useState<{ enabled: boolean; blocked?: boolean; blockedAt?: string | null; blockedBy?: string | null; blockedReason?: string | null; enterpriseAccess?: string | null; grantedAt: string | null; grantedBy: string | null; keys: any[]; events: any[]; stats?: any } | null>(null);
  const [apiDrawerOpen, setApiDrawerOpen] = useState(false);
  const [apiAccessModal, setApiAccessModal] = useState<{ enable: boolean } | null>(null);
  const [apiAccessSaving, setApiAccessSaving] = useState(false);
  const [apiBlockModal, setApiBlockModal] = useState<{ block: boolean } | null>(null);
  const [apiBlockReason, setApiBlockReason] = useState('');
  const [apiBlockError, setApiBlockError] = useState('');

  useEffect(() => {
    const fetchDetails = async () => {
      try {
        const response = await fetch(`/api/users/${userId}`);
        const data = await response.json();
        if (data.success) {
          setDetails(data.details);
        }
      } catch (error) {
        console.error('Error fetching user details:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchDetails();
  }, [userId]);

  const fetchApiAccess = async () => {
    try {
      const response = await fetch(`/api/users/api-access?userId=${userId}`);
      const data = await response.json();
      if (data.success) {
        setApiAccess({ enabled: data.enabled, blocked: !!data.blocked, blockedAt: data.blockedAt, blockedBy: data.blockedBy, blockedReason: data.blockedReason, enterpriseAccess: data.enterpriseAccess, grantedAt: data.grantedAt, grantedBy: data.grantedBy, keys: data.keys || [], events: data.events || [], stats: data.stats });
      }
    } catch (error) {
      console.error('Error fetching API access:', error);
    }
  };

  useEffect(() => {
    fetchApiAccess();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const handleApiAccessToggle = async () => {
    if (!apiAccessModal) return;
    setApiAccessSaving(true);
    try {
      const response = await fetch('/api/users/api-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, enabled: apiAccessModal.enable }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        alert(`Failed to update API access: ${data.error || 'Unknown error'}`);
        return;
      }
      setApiAccessModal(null);
      await fetchApiAccess();
    } catch (error) {
      console.error('Error updating API access:', error);
      alert('Failed to update API access');
    } finally {
      setApiAccessSaving(false);
    }
  };

  const handleApiBlock = async () => {
    if (!apiBlockModal) return;
    if (apiBlockModal.block && apiBlockReason.trim().length < 5) {
      setApiBlockError('Write a short reason. The user sees it on their API tab.');
      return;
    }
    setApiAccessSaving(true);
    setApiBlockError('');
    try {
      const response = await fetch('/api/users/api-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(apiBlockModal.block ? { userId, action: 'block', reason: apiBlockReason.trim() } : { userId, action: 'unblock' }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) {
        setApiBlockError(data.error || 'Could not update the block.');
        return;
      }
      setApiBlockModal(null);
      setApiBlockReason('');
      await fetchApiAccess();
    } catch (error) {
      console.error('Error updating API block:', error);
      setApiBlockError('Could not update the block.');
    } finally {
      setApiAccessSaving(false);
    }
  };

  const handleEditLink = (link: LinkData) => {
    setEditingLink(link);
    setLinkFormData({
      url: link.url,
      disabled: link.disabled,
      projectId: link.projectId
    });
  };

  const handleUpdateLink = async () => {
    if (!editingLink) return;

    try {
      const response = await fetch(`/api/links/${editingLink._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(linkFormData)
      });

      if (response.ok) {
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const data = await detailsResponse.json();
        if (data.success) {
          setDetails(data.details);
        }
        setEditingLink(null);
        alert('Link updated successfully!');
      } else {
        alert('Failed to update link');
      }
    } catch (error) {
      console.error('Error updating link:', error);
      alert('Error updating link');
    }
  };

  const handleDeleteLink = async () => {
    if (!editingLink) return;

    if (!confirm('Are you sure you want to delete this link? This action cannot be undone.')) {
      return;
    }

    try {
      const response = await fetch(`/api/links/${editingLink._id}`, {
        method: 'DELETE'
      });

      if (response.ok) {
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const data = await detailsResponse.json();
        if (data.success) {
          setDetails(data.details);
        }
        setEditingLink(null);
        alert('Link deleted successfully!');
      } else {
        alert('Failed to delete link');
      }
    } catch (error) {
      console.error('Error deleting link:', error);
      alert('Error deleting link');
    }
  };

  const handleEditKeyword = (keyword: KeywordData) => {
    setEditingKeyword(keyword);
    setKeywordFormData({
      keyword: keyword.keyword,
      disabled: keyword.disabled,
      projectId: keyword.projectId
    });
  };

  const handleUpdateKeyword = async () => {
    if (!editingKeyword) return;

    try {
      const response = await fetch(`/api/keywords/${editingKeyword._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(keywordFormData)
      });

      if (response.ok) {
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const data = await detailsResponse.json();
        if (data.success) {
          setDetails(data.details);
        }
        setEditingKeyword(null);
        alert('Keyword updated successfully!');
      } else {
        alert('Failed to update keyword');
      }
    } catch (error) {
      console.error('Error updating keyword:', error);
      alert('Error updating keyword');
    }
  };

  const handleDeleteKeyword = async () => {
    if (!editingKeyword) return;

    if (!confirm('Are you sure you want to delete this keyword? This action cannot be undone.')) {
      return;
    }

    try {
      const response = await fetch(`/api/keywords/${editingKeyword._id}`, {
        method: 'DELETE'
      });

      if (response.ok) {
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const data = await detailsResponse.json();
        if (data.success) {
          setDetails(data.details);
        }
        setEditingKeyword(null);
        alert('Keyword deleted successfully!');
      } else {
        alert('Failed to delete keyword');
      }
    } catch (error) {
      console.error('Error deleting keyword:', error);
      alert('Error deleting keyword');
    }
  };

  const handleEditProject = (project: ProjectData) => {
    setEditingProject(project);
    setProjectFormData({
      name: project.name,
      disabled: project.disabled,
      disabledLastActive: project.disabledLastActive,
    });
  };

  const handleUpdateProject = async () => {
    if (!editingProject) return;

    try {
      const response = await fetch(`/api/projects/${editingProject._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(projectFormData)
      });

      if (response.ok) {
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const data = await detailsResponse.json();
        if (data.success) {
          setDetails(data.details);
        }
        setEditingProject(null);
        alert('Project updated successfully!');
      } else {
        alert('Failed to update project');
      }
    } catch (error) {
      console.error('Error updating project:', error);
      alert('Error updating project');
    }
  };

  const handleDeleteProject = async () => {
    if (!editingProject) return;

    if (!confirm('Are you sure you want to delete this project? This action cannot be undone.')) {
      return;
    }

    try {
      const response = await fetch(`/api/projects/${editingProject._id}`, {
        method: 'DELETE'
      });

      if (response.ok) {
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const data = await detailsResponse.json();
        if (data.success) {
          setDetails(data.details);
        }
        setEditingProject(null);
        alert('Project deleted successfully!');
      } else {
        alert('Failed to delete project');
      }
    } catch (error) {
      console.error('Error deleting project:', error);
      alert('Error deleting project');
    }
  };

  const handleResetContactDetails = async () => {
    if (!confirm('Are you sure you want to reset this user\'s contact details? This will remove their contact information.')) {
      return;
    }

    try {
      const response = await fetch(`/api/users/${userId}/reset-contact`, {
        method: 'POST'
      });

      if (response.ok) {
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const data = await detailsResponse.json();
        if (data.success) {
          setDetails(data.details);
        }
        setShowContactModal(false);
        alert('Contact details reset successfully!');
      } else {
        alert('Failed to reset contact details');
      }
    } catch (error) {
      console.error('Error resetting contact details:', error);
      alert('Error resetting contact details');
    }
  };

  const handleSuspendUser = async () => {
    if (!suspendModal || !suspensionReason.trim()) {
      alert('Please provide a suspension reason');
      return;
    }
    setSuspending(true);
    try {
      const response = await fetch('/api/users/suspend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: userId,
          suspensionReason: suspensionReason.trim(),
        }),
      });
      const data = await response.json();
      if (data.success) {
        setSuspendModal(null);
        setSuspensionReason('');
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const refreshData = await detailsResponse.json();
        if (refreshData.success) {
          setDetails(refreshData.details);
        }
      } else {
        alert(`Failed to suspend user: ${data.error}`);
      }
    } catch (error) {
      console.error('Error suspending user:', error);
      alert('Failed to suspend user');
    } finally {
      setSuspending(false);
    }
  };

  const handleUnsuspendUser = async () => {
    if (!unsuspendModal) return;

    setUnsuspending(true);
    try {
      const response = await fetch('/api/users/unsuspend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: userId }),
      });
      const data = await response.json();
      if (data.success) {
        setUnsuspendModal(null);
        // Refresh the user details
        const detailsResponse = await fetch(`/api/users/${userId}`);
        const refreshData = await detailsResponse.json();
        if (refreshData.success) {
          setDetails(refreshData.details);
        }
      } else {
        alert(`Failed to unsuspend user: ${data.error}`);
      }
    } catch (error) {
      console.error('Error unsuspending user:', error);
      alert('Failed to unsuspend user');
    } finally {
      setUnsuspending(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-gray-500">Loading...</div>
      </div>
    );
  }

  if (!details) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-gray-500">User not found</div>
      </div>
    );
  }

  return (
    <div>
      {/* Header */}
      <div className="mb-6">
        <button
          onClick={() => router.push('/users')}
          className="flex items-center gap-2 text-gray-600 hover:text-gray-900 mb-4"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Users
        </button>
        <div className="flex items-center justify-between">
          <h1 className="text-3xl font-bold text-gray-900">User Details</h1>
          <div className="flex items-center gap-2 flex-wrap justify-end">
          {apiAccess && (
            <button
              onClick={() => setApiAccessModal({ enable: !apiAccess.enabled })}
              className={`px-4 py-2 text-sm font-semibold rounded-lg transition flex items-center gap-2 ${apiAccess.enabled ? 'bg-gray-700 text-white hover:bg-gray-800' : 'bg-blue-600 text-white hover:bg-blue-700'}`}
            >
              <KeyRound className="w-4 h-4" />
              {apiAccess.enabled ? 'Disable API Access' : 'Enable API Access'}
            </button>
          )}
          {apiAccess && (
            <button
              onClick={() => { setApiBlockError(''); setApiBlockReason(''); setApiBlockModal({ block: !apiAccess.blocked }); }}
              data-testid="api-block-button"
              className={`px-4 py-2 text-sm font-semibold rounded-lg transition flex items-center gap-2 ${apiAccess.blocked ? 'bg-green-600 text-white hover:bg-green-700' : 'bg-white text-red-700 border border-red-300 hover:bg-red-50'}`}
            >
              <Ban className="w-4 h-4" />
              {apiAccess.blocked ? 'Remove API Block' : 'Block API Access'}
            </button>
          )}
          {!details.user.isSuspended ? (
            <button
              onClick={() => setSuspendModal({ open: true, userName: details.user.fullName })}
              className="px-4 py-2 text-sm font-semibold rounded-lg transition bg-red-600 text-white hover:bg-red-700 flex items-center gap-2"
            >
              <Ban className="w-4 h-4" />
              Suspend User
            </button>
          ) : (
            <button
              onClick={() => setUnsuspendModal({ open: true, userName: details.user.fullName })}
              className="px-4 py-2 text-sm font-semibold rounded-lg transition bg-green-600 text-white hover:bg-green-700 flex items-center gap-2"
            >
              <CheckCircle className="w-4 h-4" />
              Unsuspend User
            </button>
          )}
          </div>
        </div>
      </div>

      {/* User Info Card */}
      <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-200 mb-6">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center">
              <User className="w-8 h-8 text-blue-600" />
            </div>
            <div>
              <div className="flex items-center gap-3">
                <h2 className="text-2xl font-bold text-gray-900">{details.user.fullName}</h2>
                {details.subscription && (
                  <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-md bg-purple-100 text-purple-800">
                    {details.subscription.planName}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 text-gray-600 mt-1">
                <Mail className="w-4 h-4" />
                {details.user.email}
              </div>
              <div className="flex items-center gap-2 text-gray-500 text-sm mt-1">
                <Calendar className="w-4 h-4" />
                Joined {new Date(details.user.createdAt).toLocaleDateString()}
              </div>
            </div>
          </div>
          <div className="text-right">
            <div className="flex items-center gap-2 justify-end mb-2">
              {details.user.isEmailVerified ? (
                <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-green-100 text-green-800">
                  Verified
                </span>
              ) : (
                <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-orange-100 text-orange-800">
                  Unverified
                </span>
              )}
              {details.user.isSuspended && (
                <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-red-100 text-red-800">
                  Suspended
                </span>
              )}
              {details.user.verifiedPublisherAt && (
                <a
                  href="/verified-publishers"
                  className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                  title="Holds a Verified Publisher security deposit"
                >
                  Verified Publisher
                </a>
              )}
            </div>
            <div className="text-sm text-gray-500 mt-2">
              Last active: {details.user.lastActive ? new Date(details.user.lastActive).toLocaleDateString() : 'Never'}
            </div>
            {details.user.UTM && (details.user.UTM.utm_source || details.user.UTM.gclid || details.user.UTM.fbclid || details.user.UTM.ttclid || details.user.UTM.twclid || details.user.UTM.msclkid || details.user.UTM.li_fat_id) && (
              <div className="text-sm text-gray-500 mt-1 relative group inline-block">
                Source: <span className="font-semibold text-blue-600 cursor-help">
                  {details.user.UTM.utm_source ? details.user.UTM.utm_source :
                   (details.user.UTM.gclid || details.user.UTM.gbraid || details.user.UTM.wbraid) ? 'Google Ads' :
                   details.user.UTM.fbclid ? 'Facebook Ads' :
                   details.user.UTM.ttclid ? 'TikTok Ads' :
                   details.user.UTM.twclid ? 'Twitter Ads' :
                   details.user.UTM.msclkid ? 'Microsoft Ads' :
                   details.user.UTM.li_fat_id ? 'LinkedIn Ads' : 'Unknown'}
                </span>
                {/* Tooltip with full details */}
                <div className="absolute top-full right-0 mt-2 px-3 py-2 bg-gray-900 text-white text-xs rounded-lg shadow-xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 whitespace-nowrap z-50 min-w-max">
                  <div className="absolute bottom-full right-4 mb-[-4px] w-2 h-2 bg-gray-900 rotate-45"></div>
                  <div className="space-y-1">
                    {details.user.UTM.utm_source && (
                      <div><span className="text-gray-400">Source:</span> {details.user.UTM.utm_source}</div>
                    )}
                    {details.user.UTM.utm_medium && (
                      <div><span className="text-gray-400">Medium:</span> {details.user.UTM.utm_medium}</div>
                    )}
                    {details.user.UTM.utm_campaign && (
                      <div><span className="text-gray-400">Campaign:</span> {details.user.UTM.utm_campaign}</div>
                    )}
                    {details.user.UTM.utm_term && (
                      <div><span className="text-gray-400">Term:</span> {details.user.UTM.utm_term}</div>
                    )}
                    {details.user.UTM.utm_content && (
                      <div><span className="text-gray-400">Content:</span> {details.user.UTM.utm_content}</div>
                    )}
                    {(details.user.UTM.gclid || details.user.UTM.gbraid || details.user.UTM.wbraid) && (
                      <>
                        <div className="font-semibold text-blue-300 border-b border-gray-700 pb-1 mb-1 text-left">Google Ads</div>
                        {details.user.UTM.gclid && (
                          <div className="text-left"><span className="text-gray-400">GCLID:</span> {details.user.UTM.gclid.substring(0, 20)}...</div>
                        )}
                        {details.user.UTM.gad_campaignid && (
                          <div className="text-left"><span className="text-gray-400">Campaign ID:</span> {details.user.UTM.gad_campaignid}</div>
                        )}
                        {details.user.UTM.gad_source && (
                          <div className="text-left"><span className="text-gray-400">Ad Source:</span> {details.user.UTM.gad_source}</div>
                        )}
                      </>
                    )}
                    {details.user.UTM.fbclid && (
                      <>
                        <div className="font-semibold text-blue-400 pt-1 mt-1 border-t border-gray-700">Facebook Ads</div>
                        <div><span className="text-gray-400">FBCLID:</span> {details.user.UTM.fbclid.substring(0, 20)}...</div>
                      </>
                    )}
                    {details.user.UTM.ttclid && (
                      <>
                        <div className="font-semibold text-pink-300 pt-1 mt-1 border-t border-gray-700">TikTok Ads</div>
                        <div><span className="text-gray-400">TTCLID:</span> {details.user.UTM.ttclid.substring(0, 20)}...</div>
                      </>
                    )}
                    {details.user.UTM.twclid && (
                      <>
                        <div className="font-semibold text-sky-300 pt-1 mt-1 border-t border-gray-700">Twitter Ads</div>
                        <div><span className="text-gray-400">TWCLID:</span> {details.user.UTM.twclid.substring(0, 20)}...</div>
                      </>
                    )}
                    {details.user.UTM.msclkid && (
                      <>
                        <div className="font-semibold text-cyan-300 pt-1 mt-1 border-t border-gray-700">Microsoft Ads</div>
                        <div><span className="text-gray-400">MSCLKID:</span> {details.user.UTM.msclkid.substring(0, 20)}...</div>
                      </>
                    )}
                    {details.user.UTM.li_fat_id && (
                      <>
                        <div className="font-semibold text-blue-300 pt-1 mt-1 border-t border-gray-700">LinkedIn Ads</div>
                        <div><span className="text-gray-400">LI_FAT_ID:</span> {details.user.UTM.li_fat_id.substring(0, 20)}...</div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
            <div className="mt-2">
              {details.user.contactDetails && (
                <button
                  onClick={() => setShowContactModal(true)}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 transition"
                >
                  <MessageCircle className="w-3 h-3" />
                  Contact Details
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Partner API access (summary; full detail in the side drawer) */}
      {apiAccess && (
        <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-200 mb-6">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3 flex-wrap">
              <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-blue-600" />
                Partner and Publisher API
              </h3>
              {apiAccess.blocked ? (
                <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-red-100 text-red-800" title={apiAccess.blockedReason || undefined}>
                  Blocked{apiAccess.blockedAt ? ` ${new Date(apiAccess.blockedAt).toLocaleDateString()}` : ''}{apiAccess.blockedBy ? ` by ${apiAccess.blockedBy}` : ''}
                </span>
              ) : apiAccess.enabled ? (
                <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-blue-100 text-blue-800">
                  Enabled{apiAccess.grantedAt ? ` ${new Date(apiAccess.grantedAt).toLocaleDateString()}` : ''}{apiAccess.grantedBy ? ` by ${apiAccess.grantedBy}` : ''}
                </span>
              ) : apiAccess.enterpriseAccess ? (
                <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-blue-50 text-blue-800" title="The admin switch is off. This user has partner and publisher API access through Marketplace Enterprise.">
                  Has access · {apiAccess.enterpriseAccess}
                </span>
              ) : (
                <span className="inline-flex px-3 py-1 text-sm font-semibold rounded-full bg-gray-100 text-gray-700">Not enabled</span>
              )}
            </div>
            <button
              onClick={() => setApiDrawerOpen(true)}
              className="px-4 py-2 text-sm font-semibold rounded-lg transition bg-blue-600 text-white hover:bg-blue-700"
            >
              View details
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4">
            {[
              { label: 'Active keys', value: String(apiAccess.stats?.activeKeys ?? 0) },
              { label: 'Revoked keys', value: String(apiAccess.stats?.revokedKeys ?? 0) },
              { label: 'API orders', value: String(apiAccess.stats?.apiOrders ?? 0) },
              { label: 'Spend last 24h', value: `$${(Number(apiAccess.stats?.spend24h) || 0).toFixed(2)}` },
            ].map((tile) => (
              <div key={tile.label} className="rounded-lg bg-gray-50 border border-gray-100 px-4 py-3">
                <div className="text-xs text-gray-500">{tile.label}</div>
                <div className="text-xl font-bold text-gray-900">{tile.value}</div>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-400 mt-3">Last API use: {apiAccess.stats?.lastUsedAt ? new Date(apiAccess.stats.lastUsedAt).toLocaleString() : 'never'}. Keys, orders and the full event log are in the details drawer.</p>
        </div>
      )}
      {apiAccess && (
        <PartnerApiDrawer userId={userId as string} userName={details.user.fullName} open={apiDrawerOpen} onClose={() => setApiDrawerOpen(false)} onChanged={fetchApiAccess} />
      )}

      {/* Crypto (USDT) payout wallet: linked by a super admin only */}
      <CryptoPayoutWalletCard userId={userId as string} userName={details.user.fullName} />

      {/* Publisher balance: statement, repayments and recoveries (super admin only) */}
      <PublisherLedgerCard userId={userId as string} />

      {/* Enhanced Activity Overview */}
      <div className="bg-white rounded-xl shadow-sm p-6 mb-6 border border-gray-200">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="text-lg font-bold text-gray-900">Activity Overview</h3>
            <p className="text-sm text-gray-600 mt-0.5">Detailed breakdown of user engagement and performance</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="px-3 py-1.5 bg-gray-50 rounded-lg text-xs font-medium text-gray-700 border border-gray-200">
              Total Workspaces: <span className="font-bold text-gray-900">{details.stats.totalWorkspaces}</span>
            </span>
            {details.subscription ? (
              <div className="relative group">
                <span className="px-3 py-1.5 bg-gradient-to-r from-purple-600 to-blue-600 rounded-lg text-xs font-semibold text-white cursor-help">
                  {details.subscription.planName} • {details.subscription.currency} {(Number(details.subscription.unitPrice) / 100).toFixed(2)}/mo
                </span>
                {/* Tooltip */}
                <div className="absolute top-full right-0 mt-2 w-64 bg-gray-900 text-white text-xs rounded-lg shadow-xl p-3 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 z-50">
                  <div className="space-y-2">
                    <div className="flex justify-between pb-2 border-b border-gray-700">
                      <span className="text-gray-400">Plan</span>
                      <span className="font-semibold">{details.subscription.planName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-400">Status</span>
                      <span className="font-semibold capitalize text-green-400">{details.subscription.status}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-400">Price</span>
                      <span className="font-semibold">{details.subscription.currency} {(Number(details.subscription.unitPrice) / 100).toFixed(2)}</span>
                    </div>
                    {details.subscription.nextBillDate && (
                      <div className="flex justify-between">
                        <span className="text-gray-400">Next Billing</span>
                        <span className="font-semibold">{new Date(details.subscription.nextBillDate).toLocaleDateString()}</span>
                      </div>
                    )}
                    <div className="flex justify-between pt-2 border-t border-gray-700">
                      <span className="text-gray-400">Subscribed</span>
                      <span className="font-semibold">{new Date(details.subscription.createdAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                  {/* Arrow */}
                  <div className="absolute -top-1 right-4 w-2 h-2 bg-gray-900 transform rotate-45"></div>
                </div>
              </div>
            ) : (
              <span className="px-3 py-1.5 bg-gray-100 rounded-lg text-xs font-medium text-gray-600 border border-gray-200">
                Free Plan
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {/* Links Progress */}
          <div className="bg-white rounded-lg p-4 shadow-sm border border-gray-200">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
                <LinkIcon className="w-4 h-4 text-blue-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Links Health</span>
            </div>
            <div className="space-y-2">
              <div className="flex justify-between items-end">
                <span className="text-2xl font-bold text-gray-900">{details.stats.totalLinks}</span>
                <span className="text-xs text-gray-500">total</span>
              </div>
              {details.stats.totalLinks > 0 && (
                <>
                  <div className="w-full bg-gray-200 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-green-500 to-emerald-500 h-full rounded-full transition-all"
                      style={{ width: `${(details.stats.activeLinks / details.stats.totalLinks) * 100}%` }}
                    ></div>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-green-600 font-semibold">{Math.round((details.stats.activeLinks / details.stats.totalLinks) * 100)}% active</span>
                    <span className="text-red-600">{details.stats.disabledLinks} disabled</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Keywords Progress */}
          <div className="bg-white rounded-lg p-4 shadow-sm border border-gray-200">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-8 h-8 bg-purple-100 rounded-lg flex items-center justify-center">
                <Target className="w-4 h-4 text-purple-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Keywords Health</span>
            </div>
            <div className="space-y-2">
              <div className="flex justify-between items-end">
                <span className="text-2xl font-bold text-gray-900">{details.stats.totalKeywords}</span>
                <span className="text-xs text-gray-500">total</span>
              </div>
              {details.stats.totalKeywords > 0 && (
                <>
                  <div className="w-full bg-gray-200 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-purple-500 to-pink-500 h-full rounded-full transition-all"
                      style={{ width: `${(details.stats.activeKeywords / details.stats.totalKeywords) * 100}%` }}
                    ></div>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-purple-600 font-semibold">{Math.round((details.stats.activeKeywords / details.stats.totalKeywords) * 100)}% active</span>
                    <span className="text-red-600">{details.stats.disabledKeywords} disabled</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Projects Status */}
          <div className="bg-white rounded-lg p-4 shadow-sm border border-gray-200">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-8 h-8 bg-orange-100 rounded-lg flex items-center justify-center">
                <Globe className="w-4 h-4 text-orange-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Projects Status</span>
            </div>
            <div className="space-y-2">
              <div className="flex justify-between items-end">
                <span className="text-2xl font-bold text-gray-900">{details.stats.totalProjects}</span>
                <span className="text-xs text-gray-500">total</span>
              </div>
              {details.stats.totalProjects > 0 && (
                <>
                  <div className="w-full bg-gray-200 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-orange-500 to-amber-500 h-full rounded-full transition-all"
                      style={{ width: `${(details.stats.activeProjects / details.stats.totalProjects) * 100}%` }}
                    ></div>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-orange-600 font-semibold">{Math.round((details.stats.activeProjects / details.stats.totalProjects) * 100)}% active</span>
                    <span className="text-gray-600">{details.stats.totalProjects - details.stats.activeProjects} inactive</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Marketplace Orders */}
          <div className="bg-white rounded-lg p-4 shadow-sm border border-gray-200">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-8 h-8 bg-green-100 rounded-lg flex items-center justify-center">
                <ShoppingCart className="w-4 h-4 text-green-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Marketplace Orders</span>
            </div>
            <div className="space-y-2">
              <div className="flex justify-between items-end">
                <span className="text-sm text-gray-600">Total Orders</span>
                <span className="text-2xl font-bold text-gray-900">{details.marketplaceOrdersBuyer.length + details.marketplaceOrdersPublisher.length}</span>
              </div>
              {(details.marketplaceOrdersBuyer.length + details.marketplaceOrdersPublisher.length) > 0 && (
                <>
                  <div className="w-full bg-gray-200 rounded-full h-1.5 overflow-hidden flex">
                    <div
                      className="bg-gradient-to-r from-blue-500 to-cyan-500 h-full transition-all"
                      style={{ width: `${(details.marketplaceOrdersBuyer.length / (details.marketplaceOrdersBuyer.length + details.marketplaceOrdersPublisher.length)) * 100}%` }}
                    ></div>
                    <div
                      className="bg-gradient-to-r from-green-500 to-emerald-500 h-full transition-all"
                      style={{ width: `${(details.marketplaceOrdersPublisher.length / (details.marketplaceOrdersBuyer.length + details.marketplaceOrdersPublisher.length)) * 100}%` }}
                    ></div>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <div className="flex items-center gap-1.5">
                      <div className="w-1.5 h-1.5 bg-blue-500 rounded-full"></div>
                      <span className="text-blue-600 font-semibold">{details.marketplaceOrdersBuyer.length}</span>
                      <span className="text-gray-500">As Buyer</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="w-1.5 h-1.5 bg-green-500 rounded-full"></div>
                      <span className="text-green-600 font-semibold">{details.marketplaceOrdersPublisher.length}</span>
                      <span className="text-gray-500">As Seller</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Quick Stats Bar */}
        <div className="mt-4 pt-4 border-t border-gray-100">
          <div className="grid grid-cols-3 md:grid-cols-6 gap-3">
            <div className="bg-gray-50 rounded-lg px-3 py-2 text-center border border-gray-200">
              <div className="text-xs text-gray-600 mb-1">Orders</div>
              <div className="text-lg font-bold text-gray-900">{details.marketplace.totalOrders}</div>
            </div>
            <div className="bg-gray-50 rounded-lg px-3 py-2 text-center border border-gray-200">
              <div className="text-xs text-gray-600 mb-1">Completed</div>
              <div className="text-lg font-bold text-green-600">{details.marketplace.completedOrders}</div>
            </div>
            <div className="bg-gray-50 rounded-lg px-3 py-2 text-center border border-gray-200">
              <div className="text-xs text-gray-600 mb-1">Domains</div>
              <div className="text-lg font-bold text-gray-900">{details.marketplace.totalDomains}</div>
            </div>
            <div className="bg-gray-50 rounded-lg px-3 py-2 text-center border border-gray-200">
              <div className="text-xs text-gray-600 mb-1">Verified</div>
              <div className="text-lg font-bold text-green-600">{details.marketplace.verifiedDomains}</div>
            </div>
            <div className="bg-gray-50 rounded-lg px-3 py-2 text-center border border-gray-200">
              <div className="text-xs text-gray-600 mb-1">Active Links</div>
              <div className="text-lg font-bold text-blue-600">{details.stats.activeLinks}</div>
            </div>
            <div className="bg-gray-50 rounded-lg px-3 py-2 text-center border border-gray-200">
              <div className="text-xs text-gray-600 mb-1">Active Keywords</div>
              <div className="text-lg font-bold text-purple-600">{details.stats.activeKeywords}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Tabbed Interface */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        {/* Tab Headers */}
        <div className="border-b border-gray-200">
          <div className="flex overflow-x-auto">
            {[
              { id: 'links', label: 'Links', count: details.links.length },
              { id: 'keywords', label: 'Keywords', count: details.keywords.length },
              { id: 'projects', label: 'Projects', count: details.projects.length },
              { id: 'subscriptions', label: 'Subscriptions', count: details.subscriptionHistory.length },
              { id: 'orders', label: 'Marketplace Orders', count: (details.marketplaceOrdersBuyer.length + details.marketplaceOrdersPublisher.length) },
              { id: 'domains', label: 'Domains', count: details.domains.length }
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-6 py-3 text-sm font-medium border-b-2 transition whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'border-blue-600 text-blue-600'
                    : 'border-transparent text-gray-600 hover:text-gray-900 hover:border-gray-300'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>
        </div>

        {/* Tab Content */}
        <div className="p-6">
          {/* Links Tab */}
          {activeTab === 'links' && (
            <div className="overflow-x-auto">
              {details.links.length === 0 ? (
                <p className="text-gray-500 text-center py-8">No links found</p>
              ) : (
                <table className="w-full">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">URL</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Project</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Found</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Indexed</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Created</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {details.links.map((link) => (
                      <tr key={link._id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 text-sm">
                          <a href={link.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline flex items-center gap-1">
                            {link.url.length > 50 ? link.url.substring(0, 50) + '...' : link.url}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{link.projects?.name || 'N/A'}</td>
                        <td className="px-4 py-3 text-sm">
                          {link.disabled ? (
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-800">Disabled</span>
                          ) : (
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800">Active</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-sm">
                          {link.stats?.found ? <CheckCircle className="w-4 h-4 text-green-600" /> : <XCircle className="w-4 h-4 text-gray-400" />}
                        </td>
                        <td className="px-4 py-3 text-sm">
                          {link.indexedStats?.indexed ? <CheckCircle className="w-4 h-4 text-green-600" /> : <XCircle className="w-4 h-4 text-gray-400" />}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{new Date(link.createdAt).toLocaleDateString()}</td>
                        <td className="px-4 py-3 text-sm">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => handleEditLink(link)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100"
                              title="Edit link details"
                            >
                              <Edit className="w-3 h-3" />
                              Details
                            </button>
                            <a
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-gray-600 bg-gray-50 rounded hover:bg-gray-100"
                              title="Open link in new tab"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* Keywords Tab */}
          {activeTab === 'keywords' && (
            <div className="overflow-x-auto">
              {details.keywords.length === 0 ? (
                <p className="text-gray-500 text-center py-8">No keywords found</p>
              ) : (
                <table className="w-full">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Keyword</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Project</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Created</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {details.keywords.map((keyword) => (
                      <tr key={keyword._id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 text-sm font-medium text-gray-900">{keyword.keyword}</td>
                        <td className="px-4 py-3 text-sm text-gray-600">{keyword.projects?.name || 'N/A'}</td>
                        <td className="px-4 py-3 text-sm">
                          {keyword.disabled ? (
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-800">Disabled</span>
                          ) : (
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800">Active</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{new Date(keyword.createdAt).toLocaleDateString()}</td>
                        <td className="px-4 py-3 text-sm">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => handleEditKeyword(keyword)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100"
                              title="Edit keyword details"
                            >
                              <Edit className="w-3 h-3" />
                              Details
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* Projects Tab */}
          {activeTab === 'projects' && (
            <div className="overflow-x-auto">
              {details.projects.length === 0 ? (
                <p className="text-gray-500 text-center py-8">No projects found</p>
              ) : (
                <table className="w-full">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Project Name</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Website</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Workspace</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Created</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {details.projects.map((project) => (
                      <tr key={project._id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 text-sm font-medium text-gray-900">{project.name}</td>
                        <td className="px-4 py-3 text-sm">
                          {project.website ? (
                            <a href={project.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline flex items-center gap-1">
                              {project.website.length > 40 ? project.website.substring(0, 40) + '...' : project.website}
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <span className="text-gray-400">N/A</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{project.workspaces?.name || 'N/A'}</td>
                        <td className="px-4 py-3 text-sm">
                          {project.disabled ? (
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-800">Disabled</span>
                          ) : project.disabledLastActive ? (
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-yellow-100 text-yellow-800">Inactive</span>
                          ) : (
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800">Active</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{new Date(project.createdAt).toLocaleDateString()}</td>
                        <td className="px-4 py-3 text-sm">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => handleEditProject(project)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100"
                              title="Edit project details"
                            >
                              <Edit className="w-3 h-3" />
                              Details
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* Subscriptions Tab */}
          {activeTab === 'subscriptions' && (
            <div className="overflow-x-auto">
              {details.subscriptionHistory.length === 0 ? (
                <p className="text-gray-500 text-center py-8">No subscription history found</p>
              ) : (
                <table className="w-full">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Plan</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Price</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Created</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Next Bill Date</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Order ID</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {details.subscriptionHistory.map((order) => (
                      <tr key={order._id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 text-sm font-medium text-gray-900">{order.planName}</td>
                        <td className="px-4 py-3 text-sm text-gray-900">
                          {order.currency} {(Number(order.unitPrice) / 100).toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-sm">
                          <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                            order.status === 'active' ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'
                          }`}>
                            {order.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{new Date(order.createdAt).toLocaleDateString()}</td>
                        <td className="px-4 py-3 text-sm text-gray-600">
                          {order.nextBillDate ? new Date(order.nextBillDate).toLocaleDateString() : '-'}
                        </td>
                        <td className="px-4 py-3 text-sm">
                          <code className="text-xs bg-gray-100 px-2 py-1 rounded">{order._id.substring(0, 12)}...</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* Marketplace Orders Tab */}
          {activeTab === 'orders' && (
            <div>
              {/* As Buyer Section */}
              {details.marketplaceOrdersBuyer.length > 0 && (
                <div className="mb-6">
                  <h4 className="text-sm font-semibold text-gray-700 mb-3">As Buyer ({details.marketplaceOrdersBuyer.length})</h4>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead className="bg-gray-50 border-b border-gray-200">
                        <tr>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Service Type</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Total Price</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Platform Fee</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Created</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {details.marketplaceOrdersBuyer.map((order) => (
                          <tr key={order._id} className="hover:bg-gray-50">
                            <td className="px-4 py-3 text-sm font-medium text-gray-900">{order.domains?.domainName || 'N/A'}</td>
                            <td className="px-4 py-3 text-sm text-gray-600">{order.serviceType.replace('_', ' ')}</td>
                            <td className="px-4 py-3 text-sm font-semibold text-gray-900">${Number(order.totalPrice).toFixed(2)}</td>
                            <td className="px-4 py-3 text-sm text-gray-600">${Number(order.platformFee).toFixed(2)}</td>
                            <td className="px-4 py-3 text-sm">
                              <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                                order.status === 'completed' ? 'bg-green-100 text-green-800' :
                                order.status === 'in_progress' || order.status === 'paid' ? 'bg-blue-100 text-blue-800' :
                                'bg-gray-100 text-gray-800'
                              }`}>
                                {order.status.replace('_', ' ')}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-sm text-gray-600">{new Date(order.createdAt).toLocaleDateString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* As Publisher Section */}
              {details.marketplaceOrdersPublisher.length > 0 && (
                <div>
                  <h4 className="text-sm font-semibold text-gray-700 mb-3">As Publisher ({details.marketplaceOrdersPublisher.length})</h4>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead className="bg-gray-50 border-b border-gray-200">
                        <tr>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Buyer</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Service Type</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Total Price</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Earnings</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Status</th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Created</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {details.marketplaceOrdersPublisher.map((order) => (
                          <tr key={order._id} className="hover:bg-gray-50">
                            <td className="px-4 py-3 text-sm font-medium text-gray-900">{order.domains?.domainName || 'N/A'}</td>
                            <td className="px-4 py-3 text-sm text-gray-600">{order.users?.fullName || 'N/A'}</td>
                            <td className="px-4 py-3 text-sm text-gray-600">{order.serviceType.replace('_', ' ')}</td>
                            <td className="px-4 py-3 text-sm text-gray-600">${Number(order.totalPrice).toFixed(2)}</td>
                            <td className="px-4 py-3 text-sm font-semibold text-green-600">${Number(order.publisherEarnings).toFixed(2)}</td>
                            <td className="px-4 py-3 text-sm">
                              <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                                order.status === 'completed' ? 'bg-green-100 text-green-800' :
                                order.status === 'in_progress' || order.status === 'paid' ? 'bg-blue-100 text-blue-800' :
                                'bg-gray-100 text-gray-800'
                              }`}>
                                {order.status.replace('_', ' ')}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-sm text-gray-600">{new Date(order.createdAt).toLocaleDateString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {details.marketplaceOrdersBuyer.length === 0 && details.marketplaceOrdersPublisher.length === 0 && (
                <p className="text-gray-500 text-center py-8">No marketplace orders found</p>
              )}
            </div>
          )}

          {/* Domains Tab */}
          {activeTab === 'domains' && (
            <div className="overflow-x-auto">
              {details.domains.length === 0 ? (
                <p className="text-gray-500 text-center py-8">No domains found</p>
              ) : (
                <table className="w-full">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Domain</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Category</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Verification</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Offerings</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Created</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-900">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {details.domains.map((domain) => (
                      <tr key={domain._id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 text-sm font-medium text-gray-900">
                          <a href={`https://${domain.domainName}`} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline flex items-center gap-1">
                            {domain.domainName}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{domain.domain_categories?.name || 'N/A'}</td>
                        <td className="px-4 py-3 text-sm">
                          <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                            domain.verificationStatus === 'verified' ? 'bg-green-100 text-green-800' :
                            domain.verificationStatus === 'pending' ? 'bg-yellow-100 text-yellow-800' :
                            'bg-red-100 text-red-800'
                          }`}>
                            {domain.verificationStatus}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">{domain.publisherOfferings?.length || 0} offerings</td>
                        <td className="px-4 py-3 text-sm text-gray-600">{new Date(domain.createdAt).toLocaleDateString()}</td>
                        <td className="px-4 py-3 text-sm">
                          <a
                            href={`https://${domain.domainName}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-50 rounded hover:bg-blue-100"
                            title="Open domain in new tab"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Visit
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Link Edit Modal */}
      {editingLink && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-gray-900">Edit Link</h3>
              <button
                onClick={() => setEditingLink(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* URL Field */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  URL
                </label>
                <input
                  type="url"
                  value={linkFormData.url}
                  onChange={(e) => setLinkFormData({ ...linkFormData, url: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="https://example.com/page"
                />
              </div>

              {/* Project Selection */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Project
                </label>
                <select
                  value={linkFormData.projectId}
                  onChange={(e) => setLinkFormData({ ...linkFormData, projectId: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                >
                  <option value="">Select a project</option>
                  {details?.projects.map((project) => (
                    <option key={project._id} value={project._id}>
                      {project.name} ({project.workspaces?.name || 'No workspace'})
                    </option>
                  ))}
                </select>
              </div>

              {/* Status Toggle */}
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={linkFormData.disabled}
                    onChange={(e) => setLinkFormData({ ...linkFormData, disabled: e.target.checked })}
                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                  />
                  <span className="text-sm font-medium text-gray-700">
                    Disable link {linkFormData.disabled && <span className="text-red-600">(Warning: Link will be disabled)</span>}
                  </span>
                </label>
              </div>

              {/* Link Info */}
              <div className="bg-gray-50 rounded-lg p-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Created:</span>
                  <span className="font-medium">{new Date(editingLink.createdAt).toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Found:</span>
                  <span className="font-medium">
                    {editingLink.stats?.found ? (
                      <span className="text-green-600">✓ Yes</span>
                    ) : (
                      <span className="text-gray-400">✗ No</span>
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Indexed:</span>
                  <span className="font-medium">
                    {editingLink.indexedStats?.indexed ? (
                      <span className="text-green-600">✓ Yes</span>
                    ) : (
                      <span className="text-gray-400">✗ No</span>
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Link ID:</span>
                  <code className="text-xs bg-white px-2 py-1 rounded border">{editingLink._id}</code>
                </div>
              </div>
            </div>

            <div className="sticky bottom-0 bg-gray-50 px-6 py-4 flex items-center justify-between border-t border-gray-200">
              <button
                onClick={handleDeleteLink}
                className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4" />
                Delete Link
              </button>
              <div className="flex gap-3">
                <button
                  onClick={() => setEditingLink(null)}
                  className="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition"
                >
                  Cancel
                </button>
                <button
                  onClick={handleUpdateLink}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition"
                >
                  Update Link
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Project Edit Modal */}
      {editingProject && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-gray-900">Edit Project</h3>
              <button
                onClick={() => setEditingProject(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Project Name Field */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Project Name
                </label>
                <input
                  type="text"
                  value={projectFormData.name}
                  onChange={(e) => setProjectFormData({ ...projectFormData, name: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="Enter project name"
                />
              </div>

              {/* Status Toggles */}
              <div className="space-y-3">
                <div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={projectFormData.disabled}
                      onChange={(e) => setProjectFormData({ ...projectFormData, disabled: e.target.checked })}
                      className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                    />
                    <span className="text-sm font-medium text-gray-700">
                      Disable project {projectFormData.disabled && <span className="text-red-600">(Warning: Project will be disabled)</span>}
                    </span>
                  </label>
                </div>

                <div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={projectFormData.disabledLastActive}
                      onChange={(e) => setProjectFormData({ ...projectFormData, disabledLastActive: e.target.checked })}
                      className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                    />
                    <span className="text-sm font-medium text-gray-700">
                      Mark as inactive {projectFormData.disabledLastActive && <span className="text-yellow-600">(Warning: Project will be marked inactive)</span>}
                    </span>
                  </label>
                </div>
              </div>

              {/* Project Info */}
              <div className="bg-gray-50 rounded-lg p-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Workspace:</span>
                  <span className="font-medium">{editingProject.workspaces?.name || 'N/A'}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Created:</span>
                  <span className="font-medium">{new Date(editingProject.createdAt).toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Project ID:</span>
                  <code className="text-xs bg-white px-2 py-1 rounded border">{editingProject._id}</code>
                </div>
              </div>
            </div>

            <div className="sticky bottom-0 bg-gray-50 px-6 py-4 flex items-center justify-between border-t border-gray-200">
              <button
                onClick={handleDeleteProject}
                className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4" />
                Delete Project
              </button>
              <div className="flex gap-3">
                <button
                  onClick={() => setEditingProject(null)}
                  className="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition"
                >
                  Cancel
                </button>
                <button
                  onClick={handleUpdateProject}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition"
                >
                  Update Project
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Keyword Edit Modal */}
      {editingKeyword && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-gray-900">Edit Keyword</h3>
              <button
                onClick={() => setEditingKeyword(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Keyword Field */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Keyword
                </label>
                <input
                  type="text"
                  value={keywordFormData.keyword}
                  onChange={(e) => setKeywordFormData({ ...keywordFormData, keyword: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="Enter keyword"
                />
              </div>

              {/* Project Selection */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Project
                </label>
                <select
                  value={keywordFormData.projectId}
                  onChange={(e) => setKeywordFormData({ ...keywordFormData, projectId: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                >
                  <option value="">Select a project</option>
                  {details?.projects.map((project) => (
                    <option key={project._id} value={project._id}>
                      {project.name} ({project.workspaces?.name || 'No workspace'})
                    </option>
                  ))}
                </select>
              </div>

              {/* Status Toggle */}
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keywordFormData.disabled}
                    onChange={(e) => setKeywordFormData({ ...keywordFormData, disabled: e.target.checked })}
                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                  />
                  <span className="text-sm font-medium text-gray-700">
                    Disable keyword {keywordFormData.disabled && <span className="text-red-600">(Warning: Keyword will be disabled)</span>}
                  </span>
                </label>
              </div>

              {/* Keyword Info */}
              <div className="bg-gray-50 rounded-lg p-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Created:</span>
                  <span className="font-medium">{new Date(editingKeyword.createdAt).toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Keyword ID:</span>
                  <code className="text-xs bg-white px-2 py-1 rounded border">{editingKeyword._id}</code>
                </div>
              </div>
            </div>

            <div className="sticky bottom-0 bg-gray-50 px-6 py-4 flex items-center justify-between border-t border-gray-200">
              <button
                onClick={handleDeleteKeyword}
                className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4" />
                Delete Keyword
              </button>
              <div className="flex gap-3">
                <button
                  onClick={() => setEditingKeyword(null)}
                  className="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition"
                >
                  Cancel
                </button>
                <button
                  onClick={handleUpdateKeyword}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition"
                >
                  Update Keyword
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Contact Details Modal */}
      {showContactModal && details.user.contactDetails && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full">
            <div className="bg-gradient-to-r from-green-600 to-emerald-600 px-6 py-4 rounded-t-xl flex items-center justify-between">
              <div className="flex items-center gap-2 text-white">
                <MessageCircle className="w-5 h-5" />
                <h3 className="text-lg font-semibold">Contact Details</h3>
              </div>
              <button
                onClick={() => setShowContactModal(false)}
                className="text-white hover:text-gray-200 transition"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <div className="text-sm text-gray-600 mb-1">Contact Type</div>
                    <div className="flex items-center gap-2">
                      {details.user.contactDetails.type === 'whatsapp' ? (
                        <>
                          <MessageCircle className="w-5 h-5 text-green-600" />
                          <span className="text-lg font-semibold text-gray-900">WhatsApp</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-5 h-5 text-blue-600" />
                          <span className="text-lg font-semibold text-gray-900">Telegram</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mb-3">
                  <div className="text-sm text-gray-600 mb-1">Contact Value</div>
                  <div className="text-lg font-mono font-semibold text-gray-900 bg-white px-3 py-2 rounded border border-gray-300">
                    {details.user.contactDetails.value}
                  </div>
                </div>

                <div>
                  <div className="text-sm text-gray-600 mb-1">Updated</div>
                  <div className="text-sm text-gray-700">
                    {new Date(details.user.contactDetails.updatedAt).toLocaleString()}
                  </div>
                </div>
              </div>

              <div className="flex gap-3">
                {details.user.contactDetails.type === 'whatsapp' ? (
                  <a
                    href={`https://wa.me/${details.user.contactDetails.value.replace(/[^0-9]/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 flex items-center justify-center gap-2 px-4 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 transition font-semibold"
                  >
                    <MessageCircle className="w-5 h-5" />
                    Send WhatsApp Message
                  </a>
                ) : (
                  <a
                    href={`https://t.me/${details.user.contactDetails.value.replace('@', '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 flex items-center justify-center gap-2 px-4 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-semibold"
                  >
                    <Send className="w-5 h-5" />
                    Send Telegram Message
                  </a>
                )}
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(details.user.contactDetails!.value);
                    alert('Copied to clipboard!');
                  }}
                  className="px-4 py-3 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition font-semibold"
                >
                  Copy
                </button>
              </div>

              <button
                onClick={handleResetContactDetails}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-red-600 text-white rounded-lg hover:bg-red-700 transition font-semibold"
              >
                <Trash2 className="w-4 h-4" />
                Reset Contact Info
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Suspend User Modal */}
      {suspendModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                <Ban className="w-6 h-6 text-red-600" />
                Suspend User
              </h3>
              <button
                onClick={() => {
                  setSuspendModal(null);
                  setSuspensionReason('');
                }}
                className="text-gray-400 hover:text-gray-600 transition"
                disabled={suspending}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mb-4">
              <p className="text-gray-700 mb-2">
                You are about to suspend <span className="font-bold">{suspendModal.userName}</span>
              </p>
              <p className="text-sm text-red-600 mb-4">
                This will prevent the user from accessing their account.
              </p>
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                Suspension Reason <span className="text-red-600">*</span>
              </label>
              <textarea
                value={suspensionReason}
                onChange={(e) => setSuspensionReason(e.target.value)}
                placeholder="Enter the reason for suspension..."
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 focus:border-transparent resize-none"
                rows={4}
                disabled={suspending}
              />
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  setSuspendModal(null);
                  setSuspensionReason('');
                }}
                disabled={suspending}
                className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                onClick={handleSuspendUser}
                disabled={suspending || !suspensionReason.trim()}
                className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-lg hover:bg-red-700 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {suspending ? 'Suspending...' : 'Suspend User'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* API block modal */}
      {apiBlockModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6" data-testid="api-block-modal">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                <Ban className={`w-6 h-6 ${apiBlockModal.block ? 'text-red-600' : 'text-green-600'}`} />
                {apiBlockModal.block ? 'Block API Access' : 'Remove API Block'}
              </h3>
              <button onClick={() => setApiBlockModal(null)} className="text-gray-400 hover:text-gray-600 transition" disabled={apiAccessSaving}>
                <X className="w-5 h-5" />
              </button>
            </div>
            {apiBlockModal.block ? (
              <div className="mb-4 space-y-3">
                <p className="text-gray-700">
                  Block all API and AI assistant access for <span className="font-bold">{details.user.fullName}</span>?
                </p>
                <ul className="text-sm text-red-700 list-disc pl-5 space-y-1">
                  <li>Every key and assistant connection is revoked now, buyer and publisher.</li>
                  <li>The user cannot create keys or connect an assistant, even on a paid plan, until you remove the block.</li>
                  <li>The dashboard, orders and their plan are not affected.</li>
                </ul>
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Reason (shown to the user)</label>
                  <textarea
                    value={apiBlockReason}
                    onChange={(e) => setApiBlockReason(e.target.value)}
                    rows={3}
                    maxLength={500}
                    placeholder="e.g. Automated requests far above the documented limits."
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
              </div>
            ) : (
              <div className="mb-4 space-y-2">
                <p className="text-gray-700">
                  Remove the API block for <span className="font-bold">{details.user.fullName}</span>?
                </p>
                {apiAccess?.blockedReason && <p className="text-sm text-gray-600">Blocked for: {apiAccess.blockedReason}</p>}
                <p className="text-sm text-gray-600">Access follows their plan again. Revoked keys stay revoked: the user creates new ones and reconnects assistants.</p>
              </div>
            )}
            {apiBlockError && <p className="text-sm text-red-600 mb-3">{apiBlockError}</p>}
            <div className="flex gap-3">
              <button onClick={() => setApiBlockModal(null)} disabled={apiAccessSaving} className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
                Cancel
              </button>
              <button onClick={handleApiBlock} disabled={apiAccessSaving} data-testid="api-block-confirm" className={`flex-1 px-4 py-2.5 text-white rounded-lg transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed ${apiBlockModal.block ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700'}`}>
                {apiAccessSaving ? 'Saving...' : apiBlockModal.block ? 'Block API Access' : 'Remove API Block'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Partner API access modal */}
      {apiAccessModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                <KeyRound className={`w-6 h-6 ${apiAccessModal.enable ? 'text-blue-600' : 'text-gray-700'}`} />
                {apiAccessModal.enable ? 'Enable API Access' : 'Disable API Access'}
              </h3>
              <button onClick={() => setApiAccessModal(null)} className="text-gray-400 hover:text-gray-600 transition" disabled={apiAccessSaving}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mb-4">
              <p className="text-gray-700 mb-2">
                You are about to {apiAccessModal.enable ? 'enable' : 'disable'} partner API access for <span className="font-bold">{details.user.fullName}</span>
              </p>
              {apiAccessModal.enable ? (
                <p className="text-sm text-blue-700 mb-4">The user gets an email and can create API keys under Marketplace Settings &gt; API Access. Keys can read the catalog and, if the user opts in, place orders paid from their own wallet within per-key caps.</p>
              ) : (
                <p className="text-sm text-red-600 mb-4">Every active key is revoked immediately and all API requests fail until access is enabled again.</p>
              )}
            </div>
            <div className="flex gap-3">
              <button onClick={() => setApiAccessModal(null)} disabled={apiAccessSaving} className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
                Cancel
              </button>
              <button onClick={handleApiAccessToggle} disabled={apiAccessSaving} className={`flex-1 px-4 py-2.5 text-white rounded-lg transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed ${apiAccessModal.enable ? 'bg-blue-600 hover:bg-blue-700' : 'bg-gray-700 hover:bg-gray-800'}`}>
                {apiAccessSaving ? 'Saving...' : apiAccessModal.enable ? 'Enable API Access' : 'Disable API Access'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unsuspend User Modal */}
      {unsuspendModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                <CheckCircle className="w-6 h-6 text-green-600" />
                Unsuspend User
              </h3>
              <button
                onClick={() => setUnsuspendModal(null)}
                className="text-gray-400 hover:text-gray-600 transition"
                disabled={unsuspending}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mb-4">
              <p className="text-gray-700 mb-2">
                You are about to unsuspend <span className="font-bold">{unsuspendModal.userName}</span>
              </p>
              <p className="text-sm text-green-600 mb-4">
                This will allow the user to regain access to their account.
              </p>
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => setUnsuspendModal(null)}
                disabled={unsuspending}
                className="flex-1 px-4 py-2.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                onClick={handleUnsuspendUser}
                disabled={unsuspending}
                className="flex-1 px-4 py-2.5 bg-green-600 text-white rounded-lg hover:bg-green-700 transition font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {unsuspending ? 'Unsuspending...' : 'Unsuspend User'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
