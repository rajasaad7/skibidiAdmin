'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { LayoutDashboard, Globe, ShoppingCart, Users, DollarSign, LogOut, User, Activity, Menu, X, Zap, Bug, Mail, Shield, Flag, Wallet, BadgeCheck, TrendingUp, Crown, MessagesSquare, ShieldCheck } from 'lucide-react';
import { useState, useEffect } from 'react';

interface SidebarProps {
  adminEmail?: string;
  userRole?: 'super_admin' | 'colleague';
}

export default function Sidebar({ adminEmail = 'admin@linkwatcher.io', userRole = 'super_admin' }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [isNavigating, setIsNavigating] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [notifications, setNotifications] = useState({ newContacts: 0, newBugs: 0, pendingDomains: 0, updateRequests: 0, pendingPayouts: 0, pendingModerationRequests: 0, openConversationFlags: 0, pendingKyc: 0, lowSinbyteBalance: false });

  useEffect(() => {
    setIsNavigating(false);
    setIsCollapsed(true); // Close sidebar on mobile after navigation
  }, [pathname]);

  useEffect(() => {
    const fetchNotifications = async () => {
      try {
        const response = await fetch('/api/notifications');
        const data = await response.json();
        if (data.success) {
          setNotifications(data.notifications);
        }
      } catch (error) {
        console.error('Error fetching notifications:', error);
      }
    };

    fetchNotifications();
    // Refresh notifications every 30 seconds
    const interval = setInterval(fetchNotifications, 30000);
    return () => clearInterval(interval);
  }, []);

  const handleNavigation = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    if (pathname !== href) {
      setIsNavigating(true);
    }
  };

  const handleLogout = async () => {
    setIsNavigating(true);
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  };

  const allNavItems = [
    { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard', roles: ['super_admin'] },
    { href: '/activity', icon: Activity, label: "Today's Activity", roles: ['super_admin', 'colleague'] },
    { href: '/users', icon: Users, label: 'Users', roles: ['super_admin'] },
    { href: '/affiliates', icon: TrendingUp, label: 'Affiliates', roles: ['super_admin'] },
    { href: '/risk-control', icon: Shield, label: 'Risk Control', roles: ['super_admin'] },
    { href: '/domains', icon: Globe, label: 'Domains', roles: ['super_admin', 'colleague'] },
    { href: '/orders', icon: ShoppingCart, label: 'Orders', roles: ['super_admin'] },
    { href: '/marketplace-pro', icon: Crown, label: 'Paid Plans', roles: ['super_admin'] },
    { href: '/payouts', icon: DollarSign, label: 'Payouts', roles: ['super_admin'] },
    { href: '/kyc-check', icon: BadgeCheck, label: 'KYC Check', roles: ['super_admin'] },
    { href: '/verified-publishers', icon: ShieldCheck, label: 'Verified Publishers', roles: ['super_admin'] },
    { href: '/balance', icon: Wallet, label: 'Balance', roles: ['super_admin'] },
    { href: '/indexer', icon: Zap, label: 'Indexer', roles: ['super_admin'] },
    { href: '/contacts', icon: Mail, label: 'Contact Submissions', roles: ['super_admin', 'colleague'] },
    { href: '/conversations', icon: MessagesSquare, label: 'Conversations', roles: ['super_admin'] },
    { href: '/moderation-requests', icon: Flag, label: 'Moderation Requests', roles: ['super_admin'] },
    { href: '/bugs', icon: Bug, label: 'Bug Reports', roles: ['super_admin'] },
  ];

  // Filter nav items based on user role
  const navItems = allNavItems.filter(item => item.roles.includes(userRole));

  return (
    <>
      {/* Loading Overlay */}
      {isNavigating && (
        <div className="fixed inset-0 bg-white bg-opacity-80 z-50 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-12 h-12 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin"></div>
            <p className="text-sm text-gray-600 font-medium">Loading...</p>
          </div>
        </div>
      )}

      {/* Mobile Overlay */}
      {!isCollapsed && (
        <div
          className="fixed inset-0 bg-black bg-opacity-50 z-30 lg:hidden"
          onClick={() => setIsCollapsed(true)}
        />
      )}

      {/* Toggle Button */}
      <button
        onClick={() => setIsCollapsed(!isCollapsed)}
        className="fixed top-4 left-4 z-50 p-2 bg-white rounded-lg shadow-lg border border-gray-200 hover:bg-gray-50 transition lg:hidden"
      >
        {isCollapsed ? <Menu className="w-5 h-5 text-gray-700" /> : <X className="w-5 h-5 text-gray-700" />}
      </button>

    <aside className={`w-64 bg-white border-r border-gray-100 h-screen flex flex-col fixed left-0 top-0 z-40 transition-transform duration-300 ${
      isCollapsed ? '-translate-x-full lg:translate-x-0' : 'translate-x-0'
    }`}>
      <div className="px-3 py-4 border-b border-gray-100">
        <div className="flex items-center gap-3 px-3 py-2">
          <div className="w-10 h-10 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center flex-shrink-0">
            <User className="w-5 h-5 text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-gray-900 truncate">Super Admin</p>
            <p className="text-xs text-gray-500 truncate">{adminEmail}</p>
          </div>
        </div>
      </div>

      <nav className="flex-1 px-3 py-4 overflow-y-auto">
        <ul className="space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = pathname === item.href;

            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={(e) => handleNavigation(e, item.href)}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition text-sm relative ${
                    isActive
                      ? 'bg-blue-50 text-blue-700 font-medium'
                      : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                  <span className="flex-1">{item.label}</span>
                  {item.href === '/contacts' && notifications.newContacts > 0 && (
                    <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-red-500 rounded-full">
                      {notifications.newContacts}
                    </span>
                  )}
                  {item.href === '/bugs' && notifications.newBugs > 0 && (
                    <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-red-500 rounded-full">
                      {notifications.newBugs}
                    </span>
                  )}
                  {item.href === '/conversations' && notifications.openConversationFlags > 0 && (
                    <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-red-500 rounded-full">
                      {notifications.openConversationFlags}
                    </span>
                  )}
                  {item.href === '/moderation-requests' && notifications.pendingModerationRequests > 0 && (
                    <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-red-500 rounded-full">
                      {notifications.pendingModerationRequests}
                    </span>
                  )}
                  {item.href === '/domains' && (notifications.pendingDomains > 0 || notifications.updateRequests > 0) && (
                    <div className="flex items-center gap-1">
                      {notifications.pendingDomains > 0 && (
                        <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-orange-500 rounded-full">
                          {notifications.pendingDomains}
                        </span>
                      )}
                      {notifications.updateRequests > 0 && (
                        <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-yellow-500 rounded-full">
                          {notifications.updateRequests}
                        </span>
                      )}
                    </div>
                  )}
                  {item.href === '/payouts' && notifications.pendingPayouts > 0 && (
                    <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-orange-500 rounded-full">
                      {notifications.pendingPayouts}
                    </span>
                  )}
                  {item.href === '/kyc-check' && notifications.pendingKyc > 0 && (
                    <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-orange-500 rounded-full" title="KYC submissions waiting for your review">
                      {notifications.pendingKyc}
                    </span>
                  )}
                  {item.href === '/indexer' && notifications.lowSinbyteBalance && (
                    <span
                      className="w-2.5 h-2.5 bg-red-500 rounded-full"
                      title="Sinbyte balance is below 500"
                    />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="px-3 py-4 border-t border-gray-100">
        <button
          onClick={handleLogout}
          className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-gray-600 hover:bg-gray-50 hover:text-gray-900 transition w-full text-sm"
        >
          <LogOut className="w-[18px] h-[18px]" />
          Logout
        </button>
      </div>
    </aside>
    </>
  );
}
