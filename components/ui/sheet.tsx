"use client"

import * as React from "react"
import * as SheetPrimitive from "@radix-ui/react-dialog"
import { XIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { ignoreAmountKeypad } from "@/lib/amount-keypad"
import { useSwipeToClose } from "@/hooks/use-swipe-to-close"

function Sheet({ ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50",
        className
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  onPointerDownOutside,
  onFocusOutside,
  onInteractOutside,
  swipeToClose = true,
  style,
  ref,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  /**
   * side="bottom" のとき、下へ引くとシートが指に追従して閉じる（既定で有効）。本文は一番上まで
   * 表示しているときだけ受け付ける。つまみは `SheetDragHandle` を置く。
   */
  swipeToClose?: boolean
}) {
  const swipe = useSwipeToClose({ enabled: swipeToClose && side === "bottom", ref })
  const { dismissing } = swipe

  return (
    <SheetPortal>
      <SheetOverlay
        className={cn(dismissing && "!animate-none")}
        style={swipe.overlayStyle}
      />
      <SheetPrimitive.Content
        ref={swipe.setRefs}
        data-slot="sheet-content"
        style={{ ...style, ...swipe.contentStyle }}
        className={cn(
          "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out fixed z-50 flex flex-col gap-4 shadow-lg transition ease-in-out data-[state=closed]:duration-300 data-[state=open]:duration-500",
          side === "right" &&
            "data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm",
          side === "left" &&
            "data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm",
          side === "top" &&
            "data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top inset-x-0 top-0 h-auto border-b",
          side === "bottom" &&
            "data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom inset-x-0 bottom-0 h-auto border-t [html[data-amount-keypad-open]_&]:bottom-[var(--amount-keypad-height)] [html[data-amount-keypad-open]_&]:max-h-[calc(85dvh-var(--amount-keypad-height))]",
          dismissing && "!animate-none",
          className
        )}
        onPointerDownOutside={(event) => {
          ignoreAmountKeypad(event)
          onPointerDownOutside?.(event)
        }}
        onFocusOutside={(event) => {
          ignoreAmountKeypad(event)
          onFocusOutside?.(event)
        }}
        onInteractOutside={(event) => {
          ignoreAmountKeypad(event)
          onInteractOutside?.(event)
        }}
        {...props}
      >
        {children}
        {side === "bottom" && <SheetPrimitive.Close ref={swipe.closeRef} tabIndex={-1} aria-hidden className="hidden" />}
        {showCloseButton && (
          <SheetPrimitive.Close className="ring-offset-background focus:ring-ring data-[state=open]:bg-secondary absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none">
            <XIcon className="size-4" />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  )
}

/** 下へ引いて閉じられることを示すつまみ。ここはスクロール位置にかかわらず引ける */
function SheetDragHandle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-sheet-drag-handle
      className={cn("flex shrink-0 touch-none justify-center pt-2 pb-1", className)}
      {...props}
    >
      <span className="bg-border h-1 w-10 rounded-full" aria-hidden />
    </div>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-foreground font-semibold", className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetDragHandle,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
