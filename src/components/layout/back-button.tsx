"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";

/**
 * Pantallas por las que se pasó desde que se abrió la app. Si hay una antes,
 * «volver» va a esa (como el botón atrás del navegador, que en la PWA del
 * iPhone no existe); si se entró directo (desde una notificación, o
 * recargando), va al Inicio, para no salirse de la app.
 */
let visited = 0;
let lastPath: string | null = null;

/** Cuenta las pantallas visitadas. Va una sola vez, en el AppShell. */
export function NavTracker() {
  const pathname = usePathname();
  useEffect(() => {
    // Comparando con la última: en dev el efecto corre dos veces al montar.
    if (pathname === lastPath) return;
    lastPath = pathname;
    visited += 1;
  }, [pathname]);
  return null;
}

function useGoBack() {
  const router = useRouter();
  return () => (visited > 1 ? router.back() : router.push("/"));
}

/**
 * «‹» delante del título de cada sección (`<h1><BackChevron />Cuentas</h1>`),
 * solo en el celular: en desktop está la barra lateral. El Inicio no lo lleva,
 * y las pantallas de detalle (/cuentas/[id]…) tienen su «← Cuentas».
 */
export function BackChevron() {
  const goBack = useGoBack();
  return (
    <button
      type="button"
      onClick={goBack}
      aria-label="Volver"
      className="-ml-1.5 mr-0.5 inline-flex shrink-0 items-center align-[-0.15em] text-muted-foreground hover:text-foreground md:hidden"
    >
      <ChevronLeft className="size-6" strokeWidth={2.25} />
    </button>
  );
}

/** «‹ Volver» suelto, para pantallas sin título arriba de todo (ej. /unirme). */
export function BackLink() {
  const goBack = useGoBack();
  return (
    <button
      type="button"
      onClick={goBack}
      className="-ml-1 inline-flex items-center text-sm text-muted-foreground hover:text-foreground md:hidden"
    >
      <ChevronLeft className="size-4" /> Volver
    </button>
  );
}
