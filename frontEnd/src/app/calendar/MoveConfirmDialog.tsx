"use client";

import { useState } from "react";
import { format } from "date-fns";
import { fr } from "date-fns/locale";
import { ArrowDown, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export type PendingMove = {
  /** Qui, quoi : « DUVERGER Camille — AB-123-CD », ou le texte d'une note. */
  title: string;
  oldStart: Date;
  newStart: Date;
  /** Rendez-vous client : la case « prévenir par SMS » est proposée. */
  canNotify: boolean;
};

function creneau(d: Date): string {
  // « lundi 21 décembre 2026 à 09:00 »
  return format(d, "EEEE d MMMM yyyy 'à' HH:mm", { locale: fr });
}

/**
 * Confirmation d'un déplacement fait à la souris dans le calendrier.
 *
 * Un glisser-déposer part vite, et parfois sans le vouloir : rien n'est
 * enregistré avant ce dialogue. La case du SMS est décochée à l'ouverture —
 * prévenir le client est un choix, pas une conséquence du geste.
 */
export default function MoveConfirmDialog({
  move,
  onCancel,
  onConfirm,
}: {
  move: PendingMove;
  onCancel: () => void;
  onConfirm: (notifyClient: boolean) => Promise<void> | void;
}) {
  const [notify, setNotify] = useState(false);
  const [saving, setSaving] = useState(false);

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Déplacer le rendez-vous ?</DialogTitle>
        </DialogHeader>
        <div className="px-6 py-4 space-y-4">
          {move.title && <p className="text-sm font-medium">{move.title}</p>}
          <div className="space-y-1.5">
            <div className="rounded-md border bg-secondary/30 px-3 py-2">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Du</p>
              <p className="text-sm first-letter:uppercase">{creneau(move.oldStart)}</p>
            </div>
            <ArrowDown className="mx-auto h-4 w-4 text-muted-foreground" />
            <div className="rounded-md border border-primary/40 bg-primary/5 px-3 py-2">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Au</p>
              <p className="text-sm font-semibold first-letter:uppercase">{creneau(move.newStart)}</p>
            </div>
          </div>
          {move.canNotify && (
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>Envoyer un SMS au client pour le prévenir du nouveau créneau</span>
            </label>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
            Annuler
          </Button>
          <Button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              await onConfirm(move.canNotify && notify);
            }}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Déplacer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
