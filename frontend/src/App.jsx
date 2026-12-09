import PlannerReminders from "./components/PlannerReminders";
import TaskManager from "./pages/TaskManager";
import { lazy, Suspense, useContext } from "react";
import AuthContext from "./context/AuthContext";
import { AccountStudyProvider } from "./context/AccountStudyProvider";
import { BrowserRouter as Router, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import Login from "./pages/Login";
import ProtectedRoute from "./components/ProtectedRoute";
import { MonitoringProvider } from "./context/MonitoringProvider";
import AppShell from "./components/AppShell";
import { NotificationProvider } from "./context/NotificationContext";
import { StudySessionProvider } from "./context/StudySessionContext";
import WellbeingCenter from "./pages/WellbeingCenter";
import {
  Dashboard,
  FocusWorkspace,
  SessionHistory,
  Settings,
} from "./pages/WorkspacePages";
import "./App.css";

const StudyAnalytics = lazy(() => import("./pages/StudyAnalytics"));
const SessionAnalysis = lazy(() => import("./pages/SessionAnalysis"));
const StudyPlanner = lazy(() => import("./pages/StudyPlanner"));

function AuthenticatedWorkspace() {
  const { token } = useContext(AuthContext);
  return <AccountStudyProvider key={token}>
    <NotificationProvider><StudySessionProvider><MonitoringProvider><PlannerReminders /><AppShell /></MonitoringProvider></StudySessionProvider></NotificationProvider>
  </AccountStudyProvider>;
}

function App() {
  return (
    <AuthProvider>
      <Router>
        <div className="App">
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route element={<ProtectedRoute><AuthenticatedWorkspace /></ProtectedRoute>}>
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/focus" element={<FocusWorkspace />} />
              <Route path="/tasks" element={<TaskManager />} />
              <Route path="/planner" element={<Suspense fallback={<p role="status">Loading study planner...</p>}><StudyPlanner /></Suspense>} />
              <Route path="/analytics" element={<Suspense fallback={<p role="status">Loading analytics...</p>}><StudyAnalytics /></Suspense>} />
              <Route path="/sessions" element={<SessionHistory />} />
              <Route path="/sessions/:sessionId" element={<Suspense fallback={<p role="status">Loading session analysis...</p>}><SessionAnalysis /></Suspense>} />
              <Route path="/wellbeing" element={<WellbeingCenter />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/chat" element={<Navigate to="/wellbeing" replace />} />
              <Route path="/chatbot" element={<Navigate to="/wellbeing" replace />} />
            </Route>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </div>
      </Router>
    </AuthProvider>
  );
}

export default App;
