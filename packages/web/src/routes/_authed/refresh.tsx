import { createFileRoute } from "@tanstack/react-router";
import { RefreshPage } from "~/components/refresh-page";

export const Route = createFileRoute("/_authed/refresh")({
  component: RefreshPage,
});
