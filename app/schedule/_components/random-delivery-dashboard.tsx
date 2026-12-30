"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { InfoPopover } from "@/app/_components/info-popover";
import { completionPercent, deliveryWorkload, randomDeliveryTotals, RANDOM_DELIVERY_WINDOW } from "@/src/domains/random-delivery";
import { displayStamp } from "@/src/lib/timezone";
import type { RandomDelivery } from "@/src/lib/types";

const statuses = [
  { key: "confirmed", label: "Confirmed" },
  { key: "pending", label: "Pending" },
  { key: "deferred", label: "Deferred" },
  { key: "uncertain", label: "Uncertain" },
  { key: "failed", label: "Failed" },
  { key: "pendingApproval", label: "Awaiting approval" },
] as const;
const tabs = [
  { key: "byCampaign", label: "Campaigns", singular: "Campaign" },
  { key: "byPlatform", label: "Platforms", singular: "Platform" },
  { key: "byAccount", label: "Accounts", singular: "Account" },
] as const;
const platformNames: Record<string, string> = { whatsapp: "WhatsApp", facebook: "Facebook", telegram: "Telegram" };
const formatCount = new Intl.NumberFormat();

function rowName(name: string, grouping: typeof tabs[number]["key"]) {
  if (grouping === "byPlatform") return platformNames[name] ?? name;
  if (grouping === "byAccount") {
    const separator = name.indexOf(":");
    if (separator !== -1) return `${platformNames[name.slice(0, separator)] ?? name.slice(0, separator)} · ${name.slice(separator + 1)}`;
  }
  return name;
}

function Progress({ name, confirmed, assigned }: { name: string; confirmed: number; assigned: number }) {
  const percent = completionPercent(confirmed, assigned);
  if (percent === null) return <>N/A</>;
  return <span className="workload-progress">
    <progress aria-label={`${name} completion`} value={confirmed} max={assigned} />{percent}%
  </span>;
}

function WorkloadOverview({ delivery }: { delivery: RandomDelivery }) {
  const workload = deliveryWorkload(delivery);
  if (!workload) return null;
  const { assigned, confirmed, evenness } = workload;
  const balance = delivery.balance;
  const state = balance?.active == null ? "Status unavailable" : balance.active !== balance.enabled
    ? "Applying change" : balance.active ? "On" : "Off";
  return <div className="workload-overview">
    <div className="workload-heading">
      <strong>Workspace completion</strong>
      {balance && <span>Workload balancing · {state}</span>}
    </div>
    {assigned ? <div className="workload-completion">
      <Progress name="Workspace" confirmed={confirmed} assigned={assigned} />
      <span>{formatCount.format(confirmed)} of {formatCount.format(assigned)} confirmed</span>
    </div> : <p className="card-note">No assigned work today.</p>}
    <div className="workload-evenness">
      <span className="heading-with-info">Distribution evenness
        <InfoPopover label="Distribution evenness">This compares confirmed post counts across accounts with assigned work on each platform. Unequal assignments can naturally lower the score. A score needs at least two accounts and one confirmation.</InfoPopover>
      </span>
      {evenness.map(({ platform, score }) => <span key={platform}>{platformNames[platform]} <strong>{score === null ? "N/A" : `${score}%`}</strong></span>)}
    </div>
  </div>;
}

/** Today owns the breakdown tabs; campaign detail keeps its existing summary. */
export function RandomDeliveryDashboard({ delivery, summary, action }: { delivery: RandomDelivery; summary: ReactNode; action?: ReactNode }) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const totals = randomDeliveryTotals(delivery.counts);
  const tab = tabs[selected];
  const accounts = tab.key === "byAccount" ? delivery.workload : undefined;
  const rows = Object.entries(delivery[tab.key]).filter(([key]) => !accounts || accounts[key]?.assigned > 0);
  const columns = statuses.filter(status => status.key !== "pendingApproval" || totals.pendingApproval > 0 || rows.some(([, counts]) => (counts.pendingApproval ?? 0) > 0));

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = (index + 1) % tabs.length; break;
      case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setSelected(next);
    tabButtons.current[next]?.focus();
  }

  return <div className="random-delivery-dashboard" role="region" aria-label="Today's random delivery" tabIndex={0}>
    <div className="schedule-summary">{summary}</div>
    <section className="card random-delivery-overview" aria-labelledby={`${id}-overview`}>
      <div className="random-delivery-heading">
        <div>
          <div className="heading-with-info"><h2 className="card-title" id={`${id}-overview`}>Random delivery</h2>
            <InfoPopover label="Random delivery">Individual ads mix across campaigns, platforms and accounts, with at least 30 minutes between ads to the same destination. Unsent ads are deferred at 22:00, without catch-up. Saved run times apply when fixed scheduling resumes.</InfoPopover>
          </div>
          <p className="card-note random-delivery-window">{RANDOM_DELIVERY_WINDOW}</p>
        </div>
        <div className="random-delivery-actions">
          {delivery.nextDispatchAt ? <p className="random-delivery-estimate">Next dispatch estimate <time dateTime={delivery.nextDispatchAt}>{displayStamp(delivery.nextDispatchAt, delivery.timezone)}</time></p> : null}
          {action}
        </div>
      </div>
      {delivery.status === "pending" ? <p className="random-delivery-pending" role="status">Delivery mode is being applied. Waiting for the bot to confirm its current mode.</p> : null}
      <dl className="random-delivery-totals" aria-label="Delivery totals">
        {statuses.filter(status => status.key !== "pendingApproval" || totals.pendingApproval > 0).map(status => <div key={status.key}>
          <dt>{status.label}</dt><dd className={`delivery-count-${status.key}`}>{formatCount.format(totals[status.key])}</dd>
        </div>)}
      </dl>
      <WorkloadOverview delivery={delivery} />
    </section>
    <section className="card random-delivery-details" aria-labelledby={`${id}-details`}>
      <div className="card-head"><h2 className="card-title" id={`${id}-details`}>Delivery details</h2></div>
      <div className="random-delivery-tabs" role="tablist" aria-label="Delivery breakdown">
        {tabs.map((item, index) => <button key={item.key} type="button" role="tab" id={`${id}-${item.key}-tab`}
          aria-selected={selected === index} aria-controls={`${id}-${item.key}-panel`} tabIndex={selected === index ? 0 : -1}
          ref={element => { tabButtons.current[index] = element; }} onClick={() => setSelected(index)} onKeyDown={event => onTabKeyDown(event, index)}>{item.label}</button>)}
      </div>
      {tabs.map((item, index) => <div key={item.key} role="tabpanel" id={`${id}-${item.key}-panel`}
        aria-labelledby={`${id}-${item.key}-tab`} hidden={selected !== index} tabIndex={0} className="random-delivery-panel">
        {selected === index ? rows.length ? <div className="random-delivery-table-scroll" role="region" aria-label={`${item.label} delivery counts`} tabIndex={0}>
          {accounts && <p className="card-note workload-note">Available accounts can post to at least one assigned destination. Pending includes in-flight claims. Totals exclude cancelled and skipped posts.</p>}
          <table className="data random-delivery-table">
            <thead><tr><th scope="col">{item.singular}</th>
              {accounts && <><th scope="col">Progress</th><th scope="col">Assigned</th></>}
              {columns.map(status => <th scope="col" key={status.key}>{status.label}</th>)}</tr></thead>
            <tbody>{rows.map(([name, counts]) => {
              const values = randomDeliveryTotals(counts);
              const account = accounts?.[name];
              const label = rowName(name, item.key);
              return <tr key={name}><th scope="row">{label}
                {account && <span className="workload-availability">{account.available == null ? "Availability unknown" : account.available ? "Available" : "Unavailable"}</span>}
              </th>
                {account && <><td><Progress name={label} confirmed={values.confirmed} assigned={account.assigned} /></td>
                  <td>{formatCount.format(account.assigned)}</td></>}
                {columns.map(status => <td key={status.key} className={values[status.key] ? `delivery-count-${status.key}` : "delivery-count-zero"}>{formatCount.format(values[status.key])}</td>)}
              </tr>;
            })}</tbody>
          </table>
        </div> : <p className="random-delivery-empty">No delivery activity for {item.label.toLowerCase()} yet.</p> : null}
      </div>)}
    </section>
  </div>;
}
