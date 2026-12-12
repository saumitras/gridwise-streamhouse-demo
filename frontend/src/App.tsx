import { lazy, Suspense, type ComponentType } from "react";
import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Empty, Loading } from "./components/ui";

const L = (f: () => Promise<{ default: ComponentType }>) => lazy(f);
const CommandCenter = L(() => import("./pages/CommandCenter"));
const NetworkPage = L(() => import("./pages/NetworkPage"));
const SitePage = L(() => import("./pages/SitePage"));
const Incidents = L(() => import("./pages/Incidents"));
const CasePage = L(() => import("./pages/CasePage"));
const Warnings = L(() => import("./pages/Warnings"));
const Drivers = L(() => import("./pages/Drivers"));
const DriverPage = L(() => import("./pages/DriverPage"));
const Field = L(() => import("./pages/Field"));
const Parts = L(() => import("./pages/Parts"));
const Agents = L(() => import("./pages/Agents"));
const Runs = L(() => import("./pages/Runs"));
const Copilot = L(() => import("./pages/Copilot"));
const Knowledge = L(() => import("./pages/Knowledge"));
const Policies = L(() => import("./pages/Policies"));
const Models = L(() => import("./pages/Models"));
const Reliability = L(() => import("./pages/Reliability"));
const Impact = L(() => import("./pages/Impact"));
const Lakehouse = L(() => import("./pages/Lakehouse"));
const Reports = L(() => import("./pages/Reports"));
const Topics = L(() => import("./pages/data/Topics"));
const Explorer = L(() => import("./pages/data/Explorer"));
const StreamhouseHealth = L(() => import("./pages/data/Streamhouse"));
const Tenants = L(() => import("./pages/admin/Tenants"));
const Users = L(() => import("./pages/admin/Users"));
const Audit = L(() => import("./pages/admin/Audit"));
const Simulation = L(() => import("./pages/admin/Simulation"));

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<S><CommandCenter /></S>} />
        <Route path="network" element={<S><NetworkPage /></S>} />
        <Route path="network/:siteId" element={<S><SitePage /></S>} />
        <Route path="incidents" element={<S><Incidents /></S>} />
        <Route path="incidents/:caseId" element={<S><CasePage /></S>} />
        <Route path="warnings" element={<S><Warnings /></S>} />
        <Route path="drivers" element={<S><Drivers /></S>} />
        <Route path="drivers/:driverId" element={<S><DriverPage /></S>} />
        <Route path="field" element={<S><Field /></S>} />
        <Route path="parts" element={<S><Parts /></S>} />
        <Route path="agents" element={<S><Agents /></S>} />
        <Route path="runs" element={<S><Runs /></S>} />
        <Route path="copilot" element={<S><Copilot /></S>} />
        <Route path="knowledge" element={<S><Knowledge /></S>} />
        <Route path="policies" element={<S><Policies /></S>} />
        <Route path="models" element={<S><Models /></S>} />
        <Route path="reliability" element={<S><Reliability /></S>} />
        <Route path="impact" element={<S><Impact /></S>} />
        <Route path="lakehouse" element={<S><Lakehouse /></S>} />
        <Route path="reports" element={<S><Reports /></S>} />
        <Route path="data/topics" element={<S><Topics /></S>} />
        <Route path="data/explorer" element={<S><Explorer /></S>} />
        <Route path="data/streamhouse" element={<S><StreamhouseHealth /></S>} />
        <Route path="admin/tenants" element={<S><Tenants /></S>} />
        <Route path="admin/users" element={<S><Users /></S>} />
        <Route path="admin/audit" element={<S><Audit /></S>} />
        <Route path="admin/simulation" element={<S><Simulation /></S>} />
        <Route path="*" element={<Empty>Page not found.</Empty>} />
      </Route>
    </Routes>
  );
}

function S({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<Loading />}>{children}</Suspense>;
}
