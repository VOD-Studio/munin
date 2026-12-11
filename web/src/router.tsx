import { createRootRoute, createRoute, createRouter, lazyRouteComponent, redirect } from "@tanstack/react-router"
import { AppShell } from "./shell"
import { parseIssueSearch } from "./admin-data"
import { MissingPage } from "./diagnostic-components"

const root = createRootRoute({ component: AppShell, notFoundComponent: () => <MissingPage /> })
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  beforeLoad: () => { throw redirect({ to: "/issues" }) },
})
const login = createRoute({
  getParentRoute: () => root,
  path: "/login",
  component: lazyRouteComponent(() => import("./login"), "LoginPage"),
})
const issues = createRoute({
  getParentRoute: () => root,
  path: "/issues",
  validateSearch: parseIssueSearch,
  component: lazyRouteComponent(() => import("./issues"), "IssuesPage"),
})
const issue = createRoute({
  getParentRoute: () => root,
  path: "/issues/$issueId",
  validateSearch: parseIssueSearch,
  component: lazyRouteComponent(() => import("./details"), "IssuePage"),
})
const incident = createRoute({
  getParentRoute: () => root,
  path: "/issues/$issueId/incidents/$incidentId",
  validateSearch: parseIssueSearch,
  component: lazyRouteComponent(() => import("./details"), "IncidentPage"),
})
const guide = createRoute({
  getParentRoute: () => root,
  path: "/components",
  component: lazyRouteComponent(() => import("./guide"), "ComponentGuide"),
})

export const router = createRouter({
  basepath: import.meta.env.BASE_URL,
  routeTree: root.addChildren([index, login, issues, issue, incident, guide]),
  scrollRestoration: true,
  defaultViewTransition: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
