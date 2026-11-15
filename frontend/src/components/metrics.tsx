"use client"

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { ChatMetrics } from "@/lib/api"
import { formatSeconds } from "@/lib/format"

export function Metrics({ metrics }: { metrics: ChatMetrics }) {
  const items = [
    metrics.ttft_ms != null && {
      label: `TTFT ${formatSeconds(metrics.ttft_ms)}`,
      hint: "Time to first token: how long before the model starts answering (includes loading it into VRAM).",
    },
    metrics.tokens_per_second != null && {
      label: `${metrics.tokens_per_second} tok/s`,
      hint: "Generation speed, in tokens per second.",
    },
    metrics.completion_tokens != null && {
      label: `${metrics.completion_tokens} tokens`,
      hint: `Tokens generated, reasoning included. Prompt: ${metrics.prompt_tokens ?? "?"} tokens.`,
    },
    { label: formatSeconds(metrics.total_ms), hint: "Total response time." },
  ].filter((item) => item !== false)

  return (
    <div className="flex flex-wrap items-center font-mono text-[11px] text-muted-foreground">
      {items.map((item, index) => (
        <Tooltip key={item.hint}>
          <TooltipTrigger className="rounded px-1 hover:bg-muted hover:text-foreground">
            {index > 0 && <span className="mr-2 text-muted-foreground/50">·</span>}
            {item.label}
          </TooltipTrigger>
          <TooltipContent>{item.hint}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}
