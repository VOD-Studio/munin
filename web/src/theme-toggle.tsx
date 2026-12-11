import { Moon, Sun } from "lucide-react"
import { useLayoutEffect, useState } from "react"
import { Button } from "@/components/ui/button"

function initialTheme() {
  const saved = window.localStorage.getItem("munin-theme")
  if (saved === "dark" || saved === "light") return saved
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

export function ThemeToggle() {
  const [theme, setTheme] = useState(initialTheme)

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark")
    window.localStorage.setItem("munin-theme", theme)
  }, [theme])

  return (
    <Button
      variant="ghost" size="icon" className="theme-button"
      aria-label={theme === "light" ? "切换到深色模式" : "切换到浅色模式"}
      onClick={() => setTheme(theme === "light" ? "dark" : "light")}
    >
      {theme === "light" ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
    </Button>
  )
}
