"use client";

import "@/lib/zod-jitless";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { ArrowClockwiseIcon, BicycleIcon, CaretDownIcon, ChartIcon, HouseIcon, MapPinIcon, SignOutIcon, StarFourIcon, UserCircleIcon, WarningCircleIcon, XIcon } from "./icons";
import { bookingSchema, dashboardSchema, type Booking, type Dashboard, type LoadError, type Page, type Trip } from "@/lib/models";
import { rideOver } from "@/lib/bike-action";
import { createDockWatch, createLateEnds, greetingOf, sameTrips, tripCheckSchema, wasDismissed } from "@/lib/trip-end";
import { createRefreshGate, createRevisionLoader, createThrottle } from "@/lib/refresh-gate";
import { sessionGate } from "@/lib/session-gate";
import { whenIdle } from "@/lib/idle";
import { type StartMode, browserStorage, guestCookie } from "@/lib/guest";
import { forgetting } from "@/lib/forget";
import { AccountPage, AccountSkeleton, Overview as OverviewPage, OverviewSkeleton, PointsPage, PointsSkeleton, StationsPage as StationsMapPage, StationsSkeleton, TripsPage, TripsSkeleton } from "./dashboard";
import { Brand, Button, LoadFailure, Modal, PageHeading, SkipLink } from "./ui";
import { Login } from "./login";
import { GuestApp } from "./guest";
import { StatsPage, StatsSkeleton, dropStats, forgetStats } from "./stats";
import { BookingBanner, BookingsContext, OngoingBanner, type Release, ReleaseSheet, UnlockModal } from "./bike-actions";
import { ViaAction } from "./via-action";
import { ApiError, getJson, loadError } from "./get-json";
import { REFRESH_FAILED, toaster } from "@/lib/toast";
import { TripEndedSheet } from "./trip-sheet";
import { useStations } from "./use-stations";
import { operations, useAccountKey, useHeldBack, useSending } from "./operations";
import { ACCOUNT_HEADER } from "@/lib/operations";
import { countedTrips } from "@/lib/stats";

const navigation = [
  { id: "overview", label: "Vue d’ensemble", mobile: "Accueil", icon: HouseIcon },
  { id: "trips", label: "Trajets", mobile: "Trajets", icon: BicycleIcon },
  { id: "stats", label: "Statistiques", mobile: "Stats", icon: ChartIcon },
  { id: "points", label: "Points", mobile: "Points", icon: StarFourIcon },
  { id: "stations", label: "Stations", mobile: "Stations", icon: MapPinIcon },
  { id: "account", label: "Compte", mobile: "Compte", icon: UserCircleIcon }
] satisfies { id: Page; label: string; mobile: string; icon: typeof HouseIcon }[];
const Overview = memo(OverviewPage);
const StationsPage = memo(StationsMapPage);
const NO_FAVORITES: number[] = [];
const mapPages: ReadonlySet<Page> = new Set(["overview", "stations"]);
const skeletons: Record<Page, () => ReactNode> = { overview: OverviewSkeleton, trips: TripsSkeleton, stats: StatsSkeleton, points: PointsSkeleton, stations: StationsSkeleton, account: AccountSkeleton };
const logoutSchema = z.object({ remoteLogout: z.boolean().optional() });
const remoteLogoutUnconfirmed = "La déconnexion est faite sur ce navigateur, mais Vélo’v ne l’a pas encore confirmée.";
type State = { kind: "signedOut"; message: string | null } | { kind: "guest" } | { kind: "loading" } | { kind: "ready"; data: Dashboard } | ({ kind: "error" } & LoadError);

function pageFromHash(): Page {
  return navigation.find((item) => item.id === window.location.hash.slice(1))?.id ?? "overview";
}
function navigate(next: Page) {
  window.location.hash = next;
  window.scrollTo({ top: 0, behavior: "auto" });
}
function rememberGuest(on: boolean) {
  document.cookie = guestCookie(on, window.location.protocol === "https:");
}
function forgetSession() {
  void forgetting.forget();
}
function subscribeHash(changed: () => void) {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
}

export function Companion({ start }: { start: StartMode }) {
  const [state, setState] = useState<State>(start === "session" ? { kind: "loading" } : start === "guest" ? { kind: "guest" } : { kind: "signedOut", message: null });
  const page = useSyncExternalStore(subscribeHash, pageFromHash, () => null);
  const { resource: stations, pending: stationsPending, inFlight: stationsInFlight, reload: reloadStations } = useStations(state.kind !== "signedOut" && state.kind !== "guest");
  const [refreshing, setRefreshing] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [unlocking, setUnlocking] = useState<Booking | null>(null);
  const [ended, setEnded] = useState<Trip[]>([]);
  const announce = useCallback((trip: Trip) => { if (countedTrips([trip]).length && !wasDismissed(browserStorage(), trip.id)) setEnded((trips) => trips.some((item) => item.id === trip.id) ? trips : [...trips, trip]); }, []);
  const [released, setReleased] = useState<Release | null>(null);
  const [standsAsked, setStandsAsked] = useState(0);
  const [stationWanted, setStationWanted] = useState<number | null>(null);
  const wantedDone = useCallback(() => setStationWanted(null), []);
  const watch = useRef<ReturnType<typeof createDockWatch> | null>(null);
  const dockedTrips = useRef(new Set<string>());
  const lateEnds = useRef(createLateEnds());
  const greeted = useRef(false);
  const refreshGate = useRef(createRefreshGate());
  const session = useRef(sessionGate);
  useHeldBack(useSending());
  const [kept, setKept] = useState(new Set<Page>());
  if (page && mapPages.has(page) && !kept.has(page)) setKept(new Set(kept).add(page));
  const ready = state.kind === "ready";
  const dashboardShown = useRef(false);
  useEffect(() => {
    dashboardShown.current = ready;
    if (ready) return whenIdle(() => setKept(new Set(mapPages)));
  }, [ready]);

  const shownAccount = useRef<string | null>(null);
  const named = () => shownAccount.current ? { [ACCOUNT_HEADER]: shownAccount.current } : undefined;
  const [loadBookings] = useState(() => createThrottle(async () => {
    const stamp = session.current.stamp();
    const list = await getJson("/api/bookings", z.array(bookingSchema), "", stamp.signal, named());
    if (stamp.live()) setBookings(list);
  }));
  const expire = useCallback(() => {
    session.current.close();
    forgetSession();
    setBookings([]);
    setEnded([]);
    setUnlocking(null);
    setReleased(null);
    setState({ kind: "signedOut", message: "Votre session a expiré. Reconnectez-vous." });
  }, []);
  const email = state.kind === "ready" ? state.data.profile.email : null;
  const emailKey = useAccountKey(email ?? "");
  useEffect(() => { shownAccount.current = email ? emailKey : null; }, [email, emailKey]);

  const [dashboard] = useState(() => createRevisionLoader<Dashboard>(async () => {
    const stamp = session.current.stamp();
    if (!stamp.live()) return null;
    setRefreshing(true);
    try {
      const data = await getJson("/api/dashboard", dashboardSchema, "Votre compte est momentanément indisponible.", stamp.signal, named());
      return stamp.live() ? data : null;
    } catch (error) {
      if (!stamp.live()) return null;
      if (error instanceof ApiError && error.status === 401) { expire(); return null; }
      const failure = loadError(error, "Votre compte est momentanément indisponible.");
      if (dashboardShown.current) toaster.show(error instanceof ApiError && error.code === "local.account.changed" ? failure.message : REFRESH_FAILED);
      else setState({ kind: "error", ...failure });
      return null;
    } finally {
      setRefreshing(false);
    }
  }, (data) => setState((current) => {
    const ongoing = data.ongoing ?? (current.kind === "ready" ? current.data.ongoing : null);
    return { kind: "ready", data: { ...data, ongoing: ongoing?.filter((trip) => !dockedTrips.current.has(trip.id)) ?? null } };
  })));
  const loadDashboard = dashboard.request;
  const riding = state.kind === "ready" && Boolean(state.data.ongoing?.length);
  const account = useMemo(() => ({ email, bookings, riding, spent: () => { forgetStats(); void loadDashboard(); }, changed: () => { forgetStats(); void loadBookings(); }, unlocked: (tripId: string | null, bikeNumber: number, sentAt?: number) => watch.current?.follow(tripId, bikeNumber, sentAt), released: setReleased, recheck: loadDashboard }), [email, bookings, riding, loadDashboard, loadBookings]);

  const patchData = useCallback((change: (data: Dashboard) => Dashboard) => {
    dashboard.bump();
    setState((current) => current.kind === "ready" ? { kind: "ready", data: change(current.data) } : current);
  }, [dashboard]);
  const setAutoSpend = useCallback((autoSpend: boolean) => patchData((data) => ({ ...data, rewards: { ...data.rewards, autoSpend } })), [patchData]);
  const setRenewal = useCallback((autoRenewal: boolean | null, autoRenewalAllowed: boolean) => {
    patchData((data) => data.subscription && data.subscription !== "unavailable" ? { ...data, subscription: { ...data.subscription, autoRenewal, autoRenewalAllowed } } : data);
    void loadDashboard();
  }, [patchData, loadDashboard]);
  const setFavorite = useCallback((number: number, favorite: boolean) => patchData((data) => {
    const others = data.profile.favorites.filter((item) => item !== number);
    return { ...data, profile: { ...data.profile, favorites: favorite ? [...others, number] : others } };
  }), [patchData]);

  useEffect(() => {
    const current = createDockWatch({
      check: () => {
        const stamp = session.current.stamp();
        return getJson("/api/trips/current", tripCheckSchema, "", stamp.signal, named()).catch((error: unknown) => {
          if (stamp.live() && error instanceof ApiError && error.status === 401) expire();
          throw error;
        });
      },
      docked: (tripId, latest) => {
        setReleased((current) => current && rideOver(current, latest) ? null : current);
        const stamp = session.current.stamp();
        dockedTrips.current.add(tripId);
        forgetStats();
        void loadDashboard().then((data) => {
          const trip = data?.trips?.find((item) => item.id === tripId) ?? (latest?.id === tripId ? latest : null);
          if (trip && stamp.live()) announce(trip);
          else if (stamp.live()) lateEnds.current.wait(tripId);
        });
      },
      listed: (ongoing) => {
        const riding = ongoing.filter((trip) => !dockedTrips.current.has(trip.id));
        setState((current) => current.kind !== "ready" || sameTrips(current.data.ongoing, riding) ? current : { kind: "ready", data: { ...current.data, ongoing: riding } });
      },
      visible: () => document.visibilityState === "visible"
    });
    watch.current = current;
    const changed = () => current.visibilityChanged();
    document.addEventListener("visibilitychange", changed);
    return () => { document.removeEventListener("visibilitychange", changed); current.stop(); watch.current = null; };
  }, [loadDashboard, expire, announce]);

  useEffect(() => {
    if (state.kind === "signedOut") { watch.current?.stop(); lateEnds.current.clear(); return; }
    if (state.kind !== "ready") return;
    for (const late of lateEnds.current.shown(state.data.trips)) { forgetStats(); announce(late); }
    for (const trip of state.data.ongoing ?? []) if (!dockedTrips.current.has(trip.id)) watch.current?.follow(trip.id);
    watch.current?.accountRead();
    if (greeted.current) return;
    const greeting = greetingOf(state.data, browserStorage());
    greeted.current = greeting.done;
    if (greeting.trip) announce(greeting.trip);
  }, [state, announce]);

  useEffect(() => {
    const changed = () => {
      window.scrollTo({ top: 0, behavior: "auto" });
      if (pageFromHash() !== "stations") setStationWanted(null);
    };
    window.addEventListener("hashchange", changed);
    if (start === "session") { void loadDashboard(); reloadStations(); void loadBookings(); }
    return () => window.removeEventListener("hashchange", changed);
  }, [start, loadDashboard, reloadStations, loadBookings]);

  function continueAsGuest() {
    rememberGuest(true);
    setState({ kind: "guest" });
  }

  function signIn() {
    rememberGuest(false);
    setState({ kind: "signedOut", message: null });
  }

  function connected() {
    session.current.end();
    greeted.current = false;
    setEnded([]);
    setUnlocking(null);
    setReleased(null);
    setStandsAsked(0);
    setStationWanted(null);
    forgetStats();
    setState({ kind: "loading" });
    dashboard.bump();
    void loadDashboard();
    reloadStations();
    void loadBookings();
    rememberGuest(false);
  }

  function refreshAll() {
    if (!refreshGate.current(dashboard.busy() || stationsInFlight.current)) return;
    forgetStats();
    void loadDashboard(); reloadStations(); void loadBookings();
  }

  function findBike(stationNumber: number) {
    setUnlocking(null);
    setStationWanted(stationNumber);
    navigate("stations");
  }

  function openLogout() { setLogoutError(null); setLogoutOpen(true); }

  async function logout() {
    session.current.close();
    watch.current?.stop();
    setLoggingOut(true);
    setLogoutError(null);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST", signal: AbortSignal.timeout(25_000) });
      if (!response.ok) throw new Error("logout");
      const answer = logoutSchema.safeParse(await response.json().catch(() => null));
      session.current.close();
      watch.current?.stop();
      setLogoutOpen(false);
      setBookings([]);
      dropStats();
      void operations.drop("profile:");
      setEnded([]);
      setUnlocking(null);
      setReleased(null);
      setState({ kind: "signedOut", message: answer.success && answer.data.remoteLogout === false ? remoteLogoutUnconfirmed : null });
      window.location.hash = "";
    } catch {
      session.current.end();
      setLogoutError("La déconnexion n’a pas abouti. Réessayez.");
      void loadDashboard();
    } finally {
      setLoggingOut(false);
    }
  }

  if (state.kind === "guest") return <GuestApp onSignIn={signIn}/>;
  if (state.kind === "signedOut") return (
    <><title>Connexion | Vélo’v+</title><Login key={state.message ?? ""} onConnected={connected} onGuest={continueAsGuest} notice={state.message}/></>
  );

  const data = state.kind === "ready" ? state.data : null;
  const label = page ? navigation.find((item) => item.id === page)?.label : "\u00a0";
  const stationData = stations.kind === "ready" ? stations.data : null;
  const freshAt = page === "stations" || state.kind === "error" ? stationData?.updatedAt : data?.updatedAt;
  const trips = data?.ongoing ?? [];
  const PageSkeleton = page ? skeletons[page] : () => null;

  return (
    <BookingsContext.Provider value={account}>
      <title>{page ? `${label} | Vélo’v+` : "Vélo’v+"}</title>
      <div className="app-layout">
        <SkipLink/>
        <aside className="sidebar">
          <Brand/>
          <nav className="main-navigation" aria-label="Navigation principale">
            {navigation.map((item) => {
              const Icon = item.icon;
              return (
                <button key={item.id} className={`nav-link ${page === item.id ? "active" : ""}`}
                  aria-current={page === item.id ? "page" : undefined} onClick={() => navigate(item.id)}>
                  <Icon size={21} weight="light" aria-hidden="true"/>{item.label}
                </button>
              );
            })}
          </nav>
          <div className="sidebar-bottom">
            <button className="nav-link" onClick={openLogout}><SignOutIcon size={21} weight="light" aria-hidden="true"/>Se déconnecter</button>
          </div>
        </aside>
        <div className="app-main">
          <header className="app-header">
            <PageHeading title={label} freshAt={freshAt ?? null}/>
            <div className="header-actions">
              <button className="icon-button" title="Actualiser"
                aria-label="Actualiser mon compte" onClick={refreshAll} disabled={refreshing}>
                <ArrowClockwiseIcon className={refreshing ? "spin" : ""} size={20} weight="light"/>
              </button>
              <button className="icon-button header-logout" title="Se déconnecter" aria-label="Se déconnecter" onClick={openLogout}>
                <SignOutIcon size={20} weight="light"/>
              </button>
            </div>
          </header>
          <main id="main-content" className="main-content" tabIndex={-1}>
            {data && trips.map((trip) => (
              <OngoingBanner key={trip.id} trip={trip} several={trips.length > 1} onFindStand={() => { setStationWanted(null); setStandsAsked((asked) => asked + 1); navigate("stations"); }}>
                <ViaAction stations={stationData?.stations ?? []} account={data.profile.email} tripId={trip.id}/>
              </OngoingBanner>
            ))}
            {bookings.map((booking) => <BookingBanner key={booking.id} booking={booking} onUnlock={() => setUnlocking(booking)}/>)}
            {state.kind === "loading" ? <div className="page-slot"><PageSkeleton/></div> :state.kind === "error" ? (
              page && mapPages.has(page) ? (
                <BookingsContext.Provider value={null}>
                  <LoadFailure failure={state} layout="banner" pending={refreshing} onRetry={() => void loadDashboard()}> Les stations restent disponibles.</LoadFailure>
                  <div className="page-slot"><StationsPage resource={stations} reload={reloadStations} reloading={stationsPending} favorites={NO_FAVORITES} stationWanted={page === "stations" ? stationWanted : null} onWantedDone={wantedDone} account={null} onFavorite={null}/></div>
                </BookingsContext.Provider>
              ) : <LoadFailure failure={state} layout="page" pending={refreshing} onRetry={() => void loadDashboard()}/>
            ) : (
              <>
                {state.data.warnings.length ? (
                  <details className="data-notice">
                    <summary><WarningCircleIcon size={17} weight="light"/>Certaines informations sont indisponibles<CaretDownIcon className="data-notice-caret" size={14} weight="bold" aria-hidden="true"/></summary>
                    <ul>{state.data.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                  </details>
                ) : null}
                {kept.has("overview") ? <div className="page-slot" hidden={page !== "overview"}><Overview data={state.data} stations={stations} navigate={navigate} reload={reloadStations} reloading={stationsPending}/></div> : null}
                {kept.has("stations") ? <div className="page-slot" hidden={page !== "stations"}><StationsPage resource={stations} reload={reloadStations} reloading={stationsPending} favorites={state.data.profile.favorites} account={state.data.profile.email} onFavorite={setFavorite} standsAsked={standsAsked} stationWanted={page === "stations" ? stationWanted : null} onWantedDone={wantedDone}/></div> : null}
                {page === "trips" ? <TripsPage data={state.data}/>
                    : page === "stats" ? <StatsPage account={state.data.profile.email}/>
                    : page === "points" ? <PointsPage data={state.data} onAutoSpend={setAutoSpend} onChanged={() => { forgetStats(); void loadDashboard(); }}/>
                      : page === "account" ? <AccountPage data={state.data} onSaved={() => void loadDashboard()} onRenewal={setRenewal}/> : null}
              </>
            )}
          </main>
        </div>
        <nav className="mobile-navigation" aria-label="Navigation mobile">
          {navigation.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} className={page === item.id ? "active" : ""}
                aria-current={page === item.id ? "page" : undefined} onClick={() => navigate(item.id)}>
                <Icon size={22} weight="light" aria-hidden="true"/><span>{item.mobile}</span>
              </button>
            );
          })}
        </nav>
        {logoutOpen ? (
          <Modal titleId="logout-title" onClose={() => { if (!loggingOut) setLogoutOpen(false); }}>
            <div className="modal-heading">
              <h2 id="logout-title">Se déconnecter ?</h2>
              <button className="icon-button" aria-label="Fermer" disabled={loggingOut} onClick={() => setLogoutOpen(false)}><XIcon size={20} weight="light"/></button>
            </div>
            {logoutError ? <p className="form-error" role="alert">{logoutError}</p> : null}
            <div className="modal-actions">
              <Button variant="ghost" disabled={loggingOut} onClick={() => setLogoutOpen(false)}>Annuler</Button>
              <Button pending={loggingOut} onClick={() => void logout()}>Se déconnecter</Button>
            </div>
          </Modal>
        ) : null}
        {unlocking ? <UnlockModal booking={unlocking} onClose={() => setUnlocking(null)} onOther={() => findBike(unlocking.stationNumber)}/> : null}
        {released ? <ReleaseSheet release={released} riding={state.kind === "ready" && Boolean(state.data.ongoing?.some((trip) => trip.bikeNumber === null || trip.bikeNumber === released.place.bikeNumber))} onClose={() => setReleased(null)}/> : null}
        {ended.length ? <TripEndedSheet key={ended[0].id} trip={ended[0]} onClose={() => setEnded((trips) => trips.filter((item) => item.id !== ended[0].id))}/> : null}
      </div>
    </BookingsContext.Provider>
  );
}

