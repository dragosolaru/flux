"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { CalendarClock, Gauge, Receipt } from "lucide-react";

import { Card, StatTile } from "@/components/ui-kit";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrency } from "@/hooks/useCurrency";
import { ApiError, apiFetch } from "@/lib/api-fetch";
import type { VehicleRecord } from "@/app/api/vehicles/[vehicleId]/record/route";

/**
 * The first screen for someone's own car.
 *
 * The dashboard was a battery hero, which was right while there was a car to
 * read and became a blank page with a green "Live" badge when there was not.
 * A vehicle here is a record — paperwork, costs, kilometres — so this shows the
 * three things that record can actually answer.
 *
 * Every one of them is null until a document or a reading arrives, and each
 * says so in its own words rather than showing a zero. "0 lei this month" is a
 * confident claim about a month nobody has uploaded anything for.
 */
export function VehicleRecordCard({ vehicleId }: { vehicleId: string }) {
  const t = useTranslations("vehicle_record");
  // Document type names already exist as `documents.type_*` and are used on the
  // documents screen. Reusing them keeps one vocabulary; inventing a second set
  // here is how the same document ends up with two names in one app.
  const td = useTranslations("documents");
  const { fromRON } = useCurrency();
  const queryClient = useQueryClient();
  const [km, setKm] = useState("");
  const [entryError, setEntryError] = useState("");

  // Typing the number is the path that always works. The photo of the car's
  // screen and the reading lifted off an ITP certificate both end up in the
  // same table, but neither is always to hand — so this is not a fallback
  // hidden behind them, it sits on the card.
  const save = useMutation({
    mutationFn: (value: number) =>
      apiFetch(`/api/vehicles/${vehicleId}/odometer`, {
        method: "POST",
        body: JSON.stringify({ km: value }),
      }),
    onSuccess: () => {
      setKm("");
      setEntryError("");
      void queryClient.invalidateQueries({ queryKey: ["vehicle-record", vehicleId] });
    },
    onError: (err) => {
      // The server refuses a number below the last one, and one that implies
      // more than a thousand kilometres a day. Both are almost always a typo,
      // and saying which is what lets someone fix it rather than retry it.
      const code = err instanceof ApiError ? err.code : null;
      setEntryError(
        code === "ODOMETER_DECREASED"
          ? t("entry_decreased")
          : code === "ODOMETER_JUMP"
            ? t("entry_jump")
            : t("entry_failed"),
      );
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = Number(km.replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(value) || value <= 0) return;
    save.mutate(value);
  }

  const { data, isLoading } = useQuery({
    queryKey: ["vehicle-record", vehicleId],
    queryFn: () => apiFetch<VehicleRecord>(`/api/vehicles/${vehicleId}/record`),
    enabled: vehicleId !== "",
    staleTime: 60_000,
  });

  if (isLoading) return <Skeleton className="h-28 w-full rounded-2xl" />;

  const currentKm = data?.odometerKm;
  const cost = data?.monthCostRon;
  const deadline = data?.nextDeadline;

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <StatTile
          className="flex-1"
          value={currentKm != null ? `${Math.round(currentKm).toLocaleString()} km` : "—"}
          label={t("odometer")}
        />
        <StatTile
          className="flex-1"
          value={cost != null ? fromRON(cost, 0) : "—"}
          label={t("month_cost")}
          accent={cost != null ? "text-chart-2" : undefined}
        />
      </div>

      {/*
        The deadline is why this screen exists. Nobody opens an app to look at a
        number; they open it not to be fined. So it gets a row of its own rather
        than a third tile, and it changes colour as it approaches — under a
        fortnight is the point where doing something about it takes planning.
      */}
      <Card variant="surface" className="flex items-center gap-3 p-3">
        <CalendarClock
          className={`size-4 shrink-0 ${
            deadline && deadline.daysLeft <= 14 ? "text-chart-3" : "text-muted-foreground"
          }`}
        />
        <div className="min-w-0 flex-1">
          {deadline ? (
            <>
              <p className="truncate text-sm font-medium">
                {td.has(`type_${deadline.type}`)
                  ? td(`type_${deadline.type}`)
                  : deadline.type}
              </p>
              <p className="text-2xs text-muted-foreground">
                {t("expires_in", { days: deadline.daysLeft })} ·{" "}
                {deadline.validUntil}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("no_deadline")}</p>
          )}
        </div>
      </Card>

      <form onSubmit={submit} className="space-y-1.5">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Gauge className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={km}
              onChange={(e) => setKm(e.target.value)}
              inputMode="numeric"
              placeholder={t("entry_placeholder")}
              aria-label={t("entry_placeholder")}
              className="h-11 w-full rounded-xl border border-border bg-muted/40 pl-9 pr-3 text-sm tabular-nums outline-none focus:border-primary"
            />
          </div>
          <button
            type="submit"
            disabled={km.trim() === "" || save.isPending}
            className="h-11 shrink-0 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {t("entry_save")}
          </button>
        </div>
        {entryError ? (
          <p className="text-2xs text-destructive">{entryError}</p>
        ) : (
          <p className="text-2xs text-muted-foreground">
            {currentKm == null ? t("no_odometer") : t("entry_hint")}
          </p>
        )}
      </form>
      {cost == null && (
        <p className="text-2xs text-muted-foreground">
          <Receipt className="mr-1 inline size-3" />
          {t("no_cost")}
        </p>
      )}
    </div>
  );
}
