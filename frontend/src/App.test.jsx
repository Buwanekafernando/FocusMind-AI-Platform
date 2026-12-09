import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import api from './services/api';

vi.mock('face-api.js', () => ({
  nets: {
    tinyFaceDetector: { loadFromUri: vi.fn() },
    faceExpressionNet: { loadFromUri: vi.fn() },
  },
  TinyFaceDetectorOptions: vi.fn(),
  detectSingleFace: vi.fn(),
}));

const tokenFor = (payload) => `header.${btoa(JSON.stringify(payload))}.signature`;

function openRoute(path) {
  localStorage.setItem('token', tokenFor({ sub: 'student@example.com', exp: Date.now() / 1000 + 3600 }));
  window.history.pushState({}, '', path);
  return render(<App />);
}

describe('FocusMind application routes', () => {
  let getUserMedia;

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
    window.history.pushState({}, '', '/');
    vi.clearAllMocks();
  });

  it('shows protected navigation and honest dashboard empty states without starting the camera', () => {
    getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    openRoute('/dashboard');

    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Focus Workspace' })).toHaveAttribute('href', '/focus');
    expect(screen.getByRole('heading', { name: /welcome to focusmind/i })).toBeInTheDocument();
    expect(screen.getByText(/study time today/i)).toBeInTheDocument();
    expect(screen.queryByText('student@example.com')).not.toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('keeps camera off when Focus Workspace mounts without session state or consent', () => {
    getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const post = vi.spyOn(api, 'post');
    openRoute('/focus');

    expect(screen.getByRole('button', { name: 'Start Session' })).toBeInTheDocument();
    expect(screen.getByText(/camera is off. start a session first/i)).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("shows the active timer while using another workspace page", () => {
    openRoute("/focus");
    fireEvent.click(screen.getByRole("button", { name: "Start Session" }));
    fireEvent.click(screen.getByRole("link", { name: "Dashboard", exact: true }));
    expect(screen.getByRole("link", { name: "Open active focus session" })).toHaveAttribute("href", "/focus");
    expect(screen.getByRole("heading", { name: "Welcome to FocusMind" })).toBeInTheDocument();
  });

  it('redirects retired chatbot paths to the Well-being Center', () => {
    openRoute('/chat');
    expect(screen.getByRole('heading', { name: 'Well-being Center' })).toBeInTheDocument();
    expect(screen.queryByText(/type your message/i)).not.toBeInTheDocument();
  });

  it('shows all planned application routes and supports category navigation', () => {
    openRoute('/tasks');
    expect(screen.getByRole('heading', { name: 'Task Manager' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Well-being Center' }));
    expect(screen.getByRole('heading', { name: 'Well-being Center' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Study habits' }));
    expect(screen.getByText('Break work into steps')).toBeInTheDocument();
    expect(screen.queryByText('Have some water')).not.toBeInTheDocument();
  });

  it('provides a page foundation at every planned route', async () => {
    await Promise.all([import('./pages/StudyPlanner'), import('./pages/StudyAnalytics')]);
    const routes = [
      ['/dashboard', /welcome to focusmind/i],
      ['/focus', 'Focus Workspace'],
      ['/tasks', 'Task Manager'],
      ['/planner', 'Study Planner'],
      ['/analytics', 'Study Analytics'],
      ['/sessions', 'Session History'],
      ['/wellbeing', 'Well-being Center'],
      ['/settings', 'Settings'],
    ];
    for (const [path, heading] of routes) {
      const view = openRoute(path);
      expect(await screen.findByRole('heading', { name: heading }, { timeout: 4000 })).toBeInTheDocument();
      view.unmount();
    }
  }, 15000);
});
