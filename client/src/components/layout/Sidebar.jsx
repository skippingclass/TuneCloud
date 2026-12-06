import { useLayoutEffect, useRef, useState } from 'react';
import { useLibraryScan } from '../../hooks/useLibraryScan.js';
import {
  Home,
  History,
  Disc,
  Users,
  Music2,
  ListMusic,
  Heart,
  Folder,
  Search,
  Settings,
  RefreshCw,
  LogOut,
  Shield,
  X,
} from 'lucide-react';

export function Sidebar({
  activeView,
  onViewChange,
  user,
  onLogout,
  onScanComplete,
  open,
  onClose,
}) {
  const isAdmin = Boolean(user?.is_admin);
  const { scanning, startScan } = useLibraryScan(onScanComplete, { enabled: isAdmin });

  const mainLinks = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'albums', label: 'Albums', icon: Disc },
    { id: 'artists', label: 'Artists', icon: Users },
    { id: 'tracks', label: 'Tracks', icon: Music2 },
    { id: 'playlists', label: 'Playlists', icon: ListMusic },
    { id: 'history', label: 'History', icon: History },
    { id: 'favorites', label: 'Favorites', icon: Heart },
    { id: 'browse', label: 'Folders', icon: Folder },
    { id: 'search', label: 'Search', icon: Search },
  ];

  const handleNav = (id) => {
    onViewChange(id);
    onClose?.();
  };

  const handleRescan = () => startScan();

  const mainNavRef = useRef(null);
  const mainBtnRefs = useRef(new Map());
  const [mainPill, setMainPill] = useState({ visible: false, top: 0, height: 36, ready: false });

  const bottomNavRef = useRef(null);
  const bottomBtnRefs = useRef(new Map());
  const [bottomPill, setBottomPill] = useState({ visible: false, top: 0, height: 34, ready: false });

  useLayoutEffect(() => {
    const updatePill = (containerEl, btnMap, setPill) => {
      const btn = btnMap.get(activeView);
      if (!containerEl || !btn || typeof btn.offsetTop !== 'number') {
        setPill((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const top = btn.offsetTop;
      const height = btn.offsetHeight || 36;
      setPill((prev) => ({ visible: true, top, height, ready: prev.visible || prev.ready }));
    };

    updatePill(mainNavRef.current, mainBtnRefs.current, setMainPill);
    updatePill(bottomNavRef.current, bottomBtnRefs.current, setBottomPill);
  }, [activeView, user?.is_admin, open]);

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 bg-black/70 backdrop-blur-sm z-40 lg:hidden transition-opacity"
          onClick={onClose}
        />
      )}
      <aside
        className={`tune-sidebar fixed lg:static inset-y-0 left-0 z-50 w-64 glass-panel border-r border-white/[0.06] flex flex-col h-full select-none transition-transform duration-300 ease-out lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand header */}
        <div className="p-5 flex items-center justify-between border-b border-white/[0.06]">
          <button
            onClick={() => handleNav('home')}
            className="sidebar-brand text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 rounded-lg p-1 -m-1"
          >
            <span className="sidebar-brand-bars" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="sidebar-brand-name text-lg font-bold tracking-tight text-white group-hover:text-accent transition-colors">
              TuneCloud
            </span>
          </button>
          <button
            onClick={onClose}
            className="lg:hidden p-1.5 rounded-lg text-surface-400 hover:text-white hover:bg-white/[0.06] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation links */}
        <div className="flex-1 overflow-y-auto px-3 py-4">
          <p className="px-3 pb-2 text-[11px] font-semibold tracking-wider text-surface-500 uppercase">
            Library
          </p>
          <div className="sidebar-nav-list" ref={mainNavRef}>
            <span
              aria-hidden="true"
              className={`sidebar-nav-pill ${mainPill.visible ? 'is-visible' : ''} ${mainPill.ready ? 'is-ready' : ''}`}
              style={{
                transform: `translate3d(0, ${mainPill.top}px, 0)`,
                height: `${mainPill.height}px`,
              }}
            />
            {mainLinks.map((item) => {
              const Icon = item.icon;
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    if (el) mainBtnRefs.current.set(item.id, el);
                    else mainBtnRefs.current.delete(item.id);
                  }}
                  onClick={() => handleNav(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`sidebar-nav-btn w-full flex items-center gap-3.5 px-3.5 py-2.5 rounded-xl text-sm font-medium group relative focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                    isActive ? 'is-active text-white' : 'text-surface-400 hover:text-surface-100'
                  }`}
                >
                  <Icon
                    className={`sidebar-nav-icon w-4 h-4 ${
                      isActive ? 'text-accent stroke-[2.5]' : 'text-surface-400'
                    }`}
                  />
                  <span className={`sidebar-nav-label ${isActive ? 'font-semibold' : ''}`}>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Bottom utility controls */}
        <div className="p-3.5 border-t border-white/[0.06] space-y-2.5 bg-black/20">
          {isAdmin && (
            <button
              disabled={Boolean(scanning)}
              onClick={handleRescan}
              className={`w-full btn-glass text-xs justify-between py-2 px-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                scanning ? 'opacity-60 cursor-not-allowed' : ''
              }`}
            >
              <span className="flex items-center gap-2">
                <RefreshCw
                  className={`w-3.5 h-3.5 text-accent ${
                    scanning ? 'animate-spin' : ''
                  }`}
                />
                <span>{scanning ? 'Scanning...' : 'Rescan library'}</span>
              </span>
            </button>
          )}

          <div className="sidebar-nav-list sidebar-nav-list--compact" ref={bottomNavRef}>
            <span
              aria-hidden="true"
              className={`sidebar-nav-pill ${bottomPill.visible ? 'is-visible' : ''} ${bottomPill.ready ? 'is-ready' : ''}`}
              style={{
                transform: `translate3d(0, ${bottomPill.top}px, 0)`,
                height: `${bottomPill.height}px`,
              }}
            />
            <button
              ref={(el) => {
                if (el) bottomBtnRefs.current.set('settings', el);
                else bottomBtnRefs.current.delete('settings');
              }}
              onClick={() => handleNav('settings')}
              aria-current={activeView === 'settings' ? 'page' : undefined}
              className={`sidebar-nav-btn w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-medium relative focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                activeView === 'settings' ? 'is-active text-white' : 'text-surface-400 hover:text-white'
              }`}
            >
              <Settings className={`sidebar-nav-icon w-4 h-4 ${activeView === 'settings' ? 'text-accent' : 'text-surface-400'}`} />
              <span className="sidebar-nav-label">Settings</span>
            </button>

            {user?.is_admin && (
              <button
                ref={(el) => {
                  if (el) bottomBtnRefs.current.set('admin', el);
                  else bottomBtnRefs.current.delete('admin');
                }}
                onClick={() => handleNav('admin')}
                aria-current={activeView === 'admin' ? 'page' : undefined}
                className={`sidebar-nav-btn w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-medium relative focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                  activeView === 'admin' ? 'is-active text-white' : 'text-surface-400 hover:text-white'
                }`}
              >
                <Shield className="sidebar-nav-icon w-4 h-4 text-accent" />
                <span className="sidebar-nav-label">Admin Panel</span>
              </button>
            )}
          </div>

          {/* User badge */}
          <div className="pt-2 border-t border-white/[0.05] flex items-center justify-between px-1.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-full bg-accent/20 border border-accent/30 text-accent font-semibold text-xs flex items-center justify-center shrink-0">
                {(user?.username || 'U')[0].toUpperCase()}
              </div>
              <span className="text-xs font-medium text-surface-300 truncate max-w-[90px]">
                {user?.username}
              </span>
            </div>
            <button
              onClick={onLogout}
              className="p-1.5 text-surface-500 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              title="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
