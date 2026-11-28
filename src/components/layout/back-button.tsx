"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Pantallas por las que se pasó desde que se abrió la app. Si hay una antes,
 * «volver» va a esa (como el botón atrás del navegador, que en la PWA del
 * iPhone no existe); si se entró directo (desde una notificación, o
 * recargando), va al Inicio, para no salirse de la app.
 */
let visited = 0;
let lastPath: string | null = null;

/**
 * Volver, en la barra de arriba del celular. Solo en las secciones (/cuentas,
 * /movimientos…): el Inicio no tiene adónde volver, y las pantallas de detalle
 * (/cuentas/[id]…) ya tienen su propio «← Cuentas» arriba del título.
 */
export function BackButton() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    // Comparando con la última: en dev el efecto corre dos veces al montar.
    if (pathname === lastPath) return;
    lastPath = pathname;
    visited += 1;
  }, [pathname]);

  const isSection = pathname !== "/" && pathname.split("/").filter(Boolean).length === 1;
  if (!isSection) return null;

  return (
    <Button
      variant="ghost"
      size="icon"
      className="-ml-2"
      aria-label="Volver"
      onClick={() => (visited > 1 ? router.back() : router.push("/"))}
    >
      <ChevronLeft className="size-5" />
    </Button>
  );
}
