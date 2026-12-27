"use client"

import * as React from "react"
import * as SelectPrimitive from "@radix-ui/react-select"
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { useIsMobile } from "@/hooks/use-mobile"
import { useSwipeToClose } from "@/hooks/use-swipe-to-close"

/** スマホのシート表示（#2103）が、閉じる操作と見出しの取得に使う */
const SelectContext = React.createContext<{
  close: () => void
  setTrigger: (node: HTMLButtonElement | null) => void
  getTitle: () => string | null
} | null>(null)

/** 中の項目がシートの見た目にするかどうか */
const SelectSheetContext = React.createContext(false)

function Select({
  open: openProp,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Root>) {
  const [openState, setOpenState] = React.useState(defaultOpen ?? false)
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const setTrigger = React.useCallback((node: HTMLButtonElement | null) => {
    triggerRef.current = node
  }, [])
  const getTitle = React.useCallback(() => {
    const trigger = triggerRef.current
    return trigger?.getAttribute("aria-label") ?? trigger?.labels?.[0]?.textContent ?? null
  }, [])
  const setOpen = (next: boolean) => {
    setOpenState(next)
    onOpenChange?.(next)
  }

  return (
    <SelectContext.Provider value={{ close: () => setOpen(false), setTrigger, getTitle }}>
      <SelectPrimitive.Root
        data-slot="select"
        open={openProp ?? openState}
        onOpenChange={setOpen}
        {...props}
      />
    </SelectContext.Provider>
  )
}

function SelectGroup({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />
}

function SelectValue({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ref,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  size?: "sm" | "default"
}) {
  const setTrigger = React.useContext(SelectContext)?.setTrigger
  const setRefs = React.useCallback(
    (node: HTMLButtonElement | null) => {
      setTrigger?.(node)
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref, setTrigger]
  )

  return (
    <SelectPrimitive.Trigger
      ref={setRefs}
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "border-input data-[placeholder]:text-muted-foreground [&_svg:not([class*='text-'])]:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 dark:hover:bg-input/50 flex w-fit items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-9 data-[size=sm]:h-8 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon className="size-4 opacity-50" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

/**
 * スマホ幅では画面下からのシートにする（#2103）。画面下への固定は globals.css の
 * `[data-select-sheet]`。見た目は取引入力の口座選択（`account-picker-pane.tsx`）に揃える。
 */
function SelectSheetContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  const context = React.useContext(SelectContext)
  const swipe = useSwipeToClose({ enabled: true })
  const [title, setTitle] = React.useState("")
  const getTitle = context?.getTitle

  React.useLayoutEffect(() => {
    setTitle(getTitle?.() ?? "選択してください")
  }, [getTitle])

  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        ref={swipe.setRefs}
        data-slot="select-content"
        data-select-sheet
        className={cn(
          "bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom z-50 mx-auto w-screen max-w-xl overflow-hidden rounded-t-2xl",
          className
        )}
        {...props}
        position="popper"
        style={{ ...props.style, ...swipe.contentStyle }}
      >
        <div data-sheet-drag-handle aria-hidden className="shrink-0 touch-none border-b px-4 pt-2 pb-2.5">
          <div className="bg-border mx-auto mb-2 h-1 w-10 rounded-full" />
          <p className="text-center text-base font-semibold">{title}</p>
        </div>
        <SelectPrimitive.Viewport className="min-h-0 overscroll-contain pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <SelectSheetContext.Provider value={true}>{children}</SelectSheetContext.Provider>
        </SelectPrimitive.Viewport>
        {/* 下へ引いて閉じるときに useSwipeToClose が押す */}
        <button ref={swipe.closeRef} type="button" tabIndex={-1} aria-hidden className="hidden" onClick={context?.close} />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

function SelectContent({
  className,
  children,
  position = "item-aligned",
  align = "center",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  const isMobile = useIsMobile()

  if (isMobile) {
    return (
      <SelectSheetContent className={className} {...props}>
        {children}
      </SelectSheetContent>
    )
  }

  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        className={cn(
          "bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 relative z-50 max-h-(--radix-select-content-available-height) min-w-[8rem] origin-(--radix-select-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-md border shadow-md",
          position === "popper" &&
            "data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1",
          className
        )}
        position={position}
        align={align}
        {...props}
      >
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          className={cn(
            "p-1",
            position === "popper" &&
              "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)] scroll-my-1"
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  const sheet = React.useContext(SelectSheetContext)

  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn(
        "text-muted-foreground px-2 py-1.5 text-xs",
        sheet && "bg-muted/40 border-y px-4",
        className
      )}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  const sheet = React.useContext(SelectSheetContext)

  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "focus:bg-accent focus:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        sheet &&
          "data-[state=checked]:bg-accent min-h-12 rounded-none border-t py-2.5 pr-12 pl-4 text-[15px] first:border-t-0 data-[state=checked]:font-medium",
        className
      )}
      {...props}
    >
      <span
        data-slot="select-item-indicator"
        className={cn(
          "absolute right-2 flex size-3.5 items-center justify-center",
          sheet && "right-4"
        )}
      >
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className={cn("size-4", sheet && "!text-primary")} />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  )
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  const sheet = React.useContext(SelectSheetContext)

  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn(
        "bg-border pointer-events-none -mx-1 my-1 h-px",
        sheet && "bg-muted/40 mx-0 my-0 h-2 border-y",
        className
      )}
      {...props}
    />
  )
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn(
        "flex cursor-default items-center justify-center py-1",
        className
      )}
      {...props}
    >
      <ChevronUpIcon className="size-4" />
    </SelectPrimitive.ScrollUpButton>
  )
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn(
        "flex cursor-default items-center justify-center py-1",
        className
      )}
      {...props}
    >
      <ChevronDownIcon className="size-4" />
    </SelectPrimitive.ScrollDownButton>
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
