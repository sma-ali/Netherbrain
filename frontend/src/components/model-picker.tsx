"use client"

import { Eye, Wrench } from "lucide-react"
import { Fragment } from "react"

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
} from "@/components/ui/select"
import { modelKey, type ModelInfo, type ProviderStatus } from "@/lib/api"
import { cn } from "@/lib/utils"

interface ModelPickerProps {
  models: ModelInfo[]
  providers: ProviderStatus[]
  value: string | null
  onChange: (key: string) => void
  loading: boolean
  disabled: boolean
  /** Texte affiché quand aucun modèle n'est sélectionné. */
  placeholder?: string
  /** Discret, dans la barre d'outils de la zone de saisie. */
  inline?: boolean
}

export function ModelPicker({
  models,
  providers,
  value,
  onChange,
  loading,
  disabled,
  placeholder = "No model",
  inline = false,
}: ModelPickerProps) {
  const selected = models.find((model) => modelKey(model) === value)

  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next)
      }}
      disabled={disabled || models.length === 0}
    >
      <SelectTrigger
        size="sm"
        aria-label="Model"
        className={cn(
          "font-mono text-xs",
          inline
            ? "h-7 max-w-56 min-w-0 border-transparent bg-transparent px-2 shadow-none hover:bg-accent dark:bg-transparent dark:hover:bg-accent"
            : "max-w-72 min-w-44",
        )}
      >
        <span className="truncate">
          {selected ? selected.id : loading ? "Loading models…" : placeholder}
        </span>
      </SelectTrigger>
      <SelectContent
        alignItemWithTrigger={false}
        align={inline ? "start" : "end"}
        className="min-w-72"
      >
        {providers.map((provider, index) => (
          <Fragment key={provider.name}>
            {index > 0 && <SelectSeparator />}
            <SelectGroup>
              <SelectLabel
                className="flex items-center gap-1.5"
                title={provider.error ?? undefined}
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    provider.available ? "bg-emerald-500" : "bg-destructive",
                  )}
                />
                {provider.name}
                {!provider.available && <span className="text-destructive">unavailable</span>}
              </SelectLabel>
              {models
                .filter((model) => model.provider === provider.name)
                .map((model) => (
                  <SelectItem key={modelKey(model)} value={modelKey(model)}>
                    <span className="font-mono text-xs">{model.id}</span>
                    <span className="ml-auto flex gap-1.5 self-center text-muted-foreground">
                      {model.tools && (
                        <Wrench
                          className="size-3.5"
                          aria-label="Can use tools: works as an agent"
                        />
                      )}
                      {model.vision && <Eye className="size-3.5" aria-label="Reads images" />}
                    </span>
                  </SelectItem>
                ))}
            </SelectGroup>
          </Fragment>
        ))}
      </SelectContent>
    </Select>
  )
}
