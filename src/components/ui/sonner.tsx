import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

// Keep toasts clear of the iPhone status bar/notch and home indicator when the app is installed (viewport-fit=cover).
const TOAST_OFFSET = {
  top: "calc(env(safe-area-inset-top, 0px) + 12px)",
  right: "max(12px, env(safe-area-inset-right, 0px))",
  bottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
  left: "max(12px, env(safe-area-inset-left, 0px))",
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      offset={TOAST_OFFSET}
      mobileOffset={TOAST_OFFSET}
      toastOptions={{
        classNames: {
          toast: "cn-toast",
          actionButton: "pointer-coarse:h-11! pointer-coarse:min-w-11 pointer-coarse:px-4!",
          cancelButton: "pointer-coarse:h-11! pointer-coarse:min-w-11 pointer-coarse:px-4!",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
