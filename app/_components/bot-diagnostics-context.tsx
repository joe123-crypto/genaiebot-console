"use client";

import { createContext, useContext } from "react";
import type { BotDiagnostics } from "@/src/lib/bot-diagnostics-types";

/** Shares the shell's status poll without adding another request on Home. */
export const BotDiagnosticsContext = createContext<BotDiagnostics | null>(null);
export const useBotDiagnostics = () => useContext(BotDiagnosticsContext);
