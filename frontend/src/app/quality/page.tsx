import type { Metadata } from "next"

import { QualityDashboard } from "@/components/quality-dashboard"

export const metadata: Metadata = {
  title: "Quality · Netherbrain",
}

export default function QualityPage() {
  return <QualityDashboard />
}
