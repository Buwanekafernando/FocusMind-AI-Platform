import { useAccountStudy } from "../context/accountStudyState";
import useMonitoring from "../hooks/useMonitoring";
import GlobalEyeAlarm from "./GlobalEyeAlarm";
import { useContext, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ArrowUpRight, CalendarDays, ChartNoAxesColumnIncreasing, ChevronDown, CircleUserRound, HeartHandshake, History, LayoutDashboard, ListTodo, LogOut, Menu, PanelLeft, Settings, Timer, X } from "lucide-react";
import AuthContext from "../context/AuthContext";
import { APP_NAME, NAV_ITEMS } from "../config/appConfig";
import NotificationCenter, { NotificationToast } from "./NotificationCenter";
import ThemeControl from "./ThemeControl";
import useStudySession from "../hooks/useStudySession";
import { formatTimer } from "../utils/formatTimer";

const icons = [LayoutDashboard, Timer, ListTodo, CalendarDays, ChartNoAxesColumnIncreasing, History, HeartHandshake, Settings];

function Navigation({ onNavigate }) {
  return <nav className="app-navigation" aria-label="Main navigation">
    {NAV_ITEMS.map(({ to, label }, index) => {
      const Icon = icons[index];
      return <NavLink key={to} to={to} title={label} onClick={onNavigate}
        className={({ isActive }) => `navigation-link${isActive ? " active" : ""}`}>
        <Icon size={18} aria-hidden="true" /><span>{label}</span>
      </NavLink>;
    })}
  </nav>;
}

export default function AppShell() {
  const { logout } = useContext(AuthContext);
  const { status, failure, cameraAuthorized, cameraSuspended, resumeCamera, stopCamera } = useMonitoring();
  const study = useStudySession();
  const account = useAccountStudy();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const drawer = useRef(null);
  const profile = useRef(null);
  const current = NAV_ITEMS.find(({ to }) => to === location.pathname)?.label ?? APP_NAME;
  const { phase, remainingMs, stopwatchElapsedMs, config } = study.snapshot;
  const timed = /^(FOCUS|BREAK)_(ACTIVE|PAUSED)$/.test(phase);
  const stopwatch = phase.startsWith("FOCUS") && config?.mode === "stopwatch";
  return <div className={`app-shell${collapsed ? " sidebar-collapsed" : ""}`}>
    <a className="skip-link" href="#workspace-content">Skip to content</a>
    <aside className="app-sidebar">
      <Link className="brand" to="/dashboard" aria-label={APP_NAME}><span className="brand-mark"><Timer size={20} aria-hidden="true" /></span><span>{APP_NAME}</span></Link>
      <Navigation />
    </aside>
    <dialog className="nav-drawer" ref={drawer} aria-label="Navigation" onClick={(event) => { if (event.target === event.currentTarget) drawer.current.close(); }}>
      <div className="drawer-header"><strong>FocusMind</strong><button className="icon-button" aria-label="Close navigation" onClick={() => drawer.current.close()}><X size={18} /></button></div>
      <Navigation onNavigate={() => drawer.current.close()} />
    </dialog>
    <div className="app-main">
      <header className="app-topbar">
        <div className="topbar-location">
          <button className="icon-button desktop-navigation" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed((value) => !value)}><PanelLeft size={19} /></button>
          <button className="icon-button mobile-navigation" aria-label="Open navigation" onClick={() => drawer.current.showModal()}><Menu size={20} /></button>
          <span>{current}</span>
        </div>
        <div className="topbar-actions">
          {location.pathname !== "/focus" && timed && <Link className="running-timer" to="/focus" aria-label="Open active focus session">
            <Timer size={16} aria-hidden="true" /><span>{formatTimer(stopwatch ? stopwatchElapsedMs : remainingMs, { countdown: !stopwatch })}</span>{phase.endsWith("PAUSED") && <small>Paused</small>}<ArrowUpRight size={13} aria-hidden="true" />
          </Link>}
          <ThemeControl compact />
          <NotificationCenter />
          <details className="account-menu" ref={profile} onKeyDown={(event) => { if (event.key === "Escape") { profile.current.open = false; profile.current.querySelector("summary").focus(); } }}>
            <summary aria-label="Account menu"><CircleUserRound size={22} aria-hidden="true" /><ChevronDown size={13} aria-hidden="true" /></summary>
            <div className="account-popover"><Link to="/settings" onClick={() => { profile.current.open = false; }}><Settings size={16} /> Account settings</Link>
            <button onClick={() => { study.reset(); logout(); navigate("/login", { replace: true }); }}><LogOut size={16} /> Log out</button></div>
          </details>
        </div>
      </header>
      <div className="global-monitoring" aria-label="Camera controls">
        <span role="status">{status}</span>
        {cameraSuspended && <button type="button" className="secondary-button" onClick={resumeCamera}>Resume Camera</button>}
        {cameraAuthorized && failure?.reason !== "user-stopped" && <button type="button" className="secondary-button" onClick={stopCamera}>Stop Camera</button>}
      </div>
      <GlobalEyeAlarm />
      <main id="workspace-content" className="page-content" tabIndex={-1}><NotificationToast />
        {account?.legacyLogin && <p role="status">Sign out and sign in again to enable saved study data for your account.</p>}
        {account?.saveNotice && <p role="status">{account.saveNotice} <button className="secondary-button" onClick={() => void account.flush()}>Retry session saves</button></p>}
        {Object.entries(account?.blockedLinks ?? {}).map(([id, title]) => <p role="status" key={id}>
          The linked task or subject for ?{title}? is unavailable. <button className="secondary-button" onClick={() => account.saveWithoutLink(id)}>Save without task or subject</button></p>)}
        {account?.notice && <p role="status">{account.notice} {account.notice.startsWith("Preferences could") && <button className="secondary-button" onClick={() => account.updateSettings({})}>Retry preferences</button>}</p>}
        <Outlet /></main>
    </div>
  </div>;
}
