import { useEffect, useState, type ReactNode } from "react";
import { SignDefs } from "./ui/led";
import { Shell } from "./ui/shell";
import { Loop } from "./pages/Loop";
import { BoxPage } from "./pages/Box";
import { ChipPage } from "./pages/Chip";
import { CouponPage } from "./pages/Coupon";
import { SchedulePage } from "./pages/Schedule";
import { MandatesPage } from "./pages/Mandates";
import { AgentsPage } from "./pages/Agents";
import { AuctionPage } from "./pages/Auction";

const PAGES: Record<string, { title: string; el: () => ReactNode }> = {
  "": { title: "Box Bond: a machine borrowed, agents lent", el: () => <Loop /> },
  box: { title: "Box Bond: is it earning?", el: () => <BoxPage /> },
  chip: { title: "Box Bond: is this one machine?", el: () => <ChipPage /> },
  coupon: { title: "Box Bond: did the box pay?", el: () => <CouponPage /> },
  schedule: { title: "Box Bond: who pressed pay?", el: () => <SchedulePage /> },
  mandates: { title: "Box Bond: who sets the limits?", el: () => <MandatesPage /> },
  agents: { title: "Box Bond: why that bid?", el: () => <AgentsPage /> },
  auction: { title: "Box Bond: who lends, at what price?", el: () => <AuctionPage /> },
};

const routeOf = () => location.hash.replace(/^#\/?/, "").split(/[/?]/)[0] ?? "";

export function App() {
  const [route, setRoute] = useState(routeOf);
  useEffect(() => {
    const on = () => { setRoute(routeOf()); window.scrollTo(0, 0); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const page = PAGES[route] ?? PAGES[""];
  useEffect(() => { document.title = page.title; }, [page]);
  return (
    <>
      <SignDefs />
      <Shell current={route || "loop"}>{page.el()}</Shell>
    </>
  );
}
