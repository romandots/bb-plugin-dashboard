import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { DashboardPanel } from "./shell/dashboard-panel";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "dashboard",
    title: "Dashboard",
    icon: "Gauge",
    path: "dashboard",
    component: DashboardPanel,
  });
  app.commands.register({
    id: "open-dashboard",
    title: "Dashboard: open the fleet board",
    defaultShortcut: { key: "d", mod: true, shift: true },
    run: ({ navigate }) => navigate.toPluginPanel("dashboard"),
  });
});
