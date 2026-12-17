"use client";

import { useState, useEffect, useMemo } from "react";
import { format, addMinutes, parseISO, differenceInMinutes } from "date-fns";
import { AlertTriangle, Car, FileText, Info, Loader2, Mail, MapPin, Phone, Plus, Trash2, User } from "lucide-react";
import { libelleReferentiel, appointmentCategoryLabels, appointmentStatusLabels } from "@/lib/labels";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  loanConflict,
  loanVehicleBlocked,
  periodeEnJours,
  type LoanConflict,
  type LoanReservationPeriod,
} from "@/lib/loanAvailability";
import ClientForm from "@/app/clients/ClientForm";
import ClientPicker from "@/components/clients/ClientPicker";
import { useClientSearch } from "@/components/clients/useClientSearch";
import VehicleFormModal from "@/app/vehicles/VehicleFormModal";
import ClientModal from "@/app/clients/ClientModal";
import VehicleModal from "@/app/vehicles/VehicleModal";

type Client = {
  id: number;
  firstName: string;
  lastName: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  postalCode?: string | null;
  city?: string | null;
  vehicles?: {
    id: number;
    licensePlate: string;
    brand?: string | null;
    model?: string | null;
    type?: string | null;
    vin?: string | null;
    mileage?: number | null;
    registrationDate?: string | null;
  }[];
};

/** « 0612345678 » → « 06 12 34 56 78 » ; tout autre format est rendu tel quel. */
function telephoneLisible(tel: string): string {
  return /^0\d{9}$/.test(tel) ? tel.replace(/(\d{2})(?=\d)/g, "$1 ") : tel;
}
// `label` depuis la migration 032 : facultatif, parce que l'API d'une
// installation non migrée ne le rendra pas et que le repli de `labels.ts` prend
// alors la main.
type Category = { id: number; code: string; label?: string | null; color: string };
type Status = { id: number; code: string; label?: string | null; color: string };
type LoanVehicle = {
  id: number;
  uniqueNumber: string;
  licensePlate: string;
  brand?: string;
  model?: string;
  active?: boolean;
};
type LoanReservationLite = LoanReservationPeriod;

/**
 * Le rendez-vous tel que le calendrier le tient déjà en mémoire, quand on clique
 * dessus. Il contient tout ce qu'il faut pour afficher le formulaire garni sans
 * attendre : le modal s'ouvrait vide pendant deux secondes, le temps de cinq appels
 * — dont le téléchargement de TOUTE la base clients et véhicules (650 Ko) pour n'en
 * afficher qu'un. L'appel du RDV est conservé en arrière-plan, pour rattraper une
 * modification faite par un autre poste depuis le dernier rafraîchissement.
 */
export type AppointmentSeed = {
  id: number;
  clientId?: number | null;
  vehicleId?: number | null;
  categoryId?: number | null;
  statusId?: number | null;
  prestation?: string | null;
  appointmentType?: string;
  appointmentSubType?: string | null;
  comment?: string | null;
  smsReminder: boolean;
  loanVehicleId?: number | null;
  loanStartDate?: string | null;
  loanEndDate?: string | null;
  clientFirstName?: string;
  clientLastName?: string;
  vehicleLicensePlate?: string;
  vehicleBrand?: string | null;
  vehicleModel?: string | null;
};

const APPOINTMENT_TYPES = ["client", "note"] as const;
// Le commentaire d'une note est affiché dans le cartouche du calendrier et en
// entier dans son infobulle : au-delà, il ne se lirait plus. La colonne est un
// TEXT, la limite est celle de l'écran, pas de la base.
const COMMENT_MAX_LENGTH = 255;
const APPOINTMENT_TYPE_LABELS: Record<string, string> = {
  client: "Client",
  note: "Note",
};

const CLIENT_SUB_TYPES = ["reception", "visite", "restitution"] as const;
type ClientSubType = (typeof CLIENT_SUB_TYPES)[number];
const CLIENT_SUB_TYPE_LABELS: Record<ClientSubType, string> = {
  reception: "Réception",
  visite: "Visite",
  restitution: "Restitution",
};

const DURATION_OPTIONS = [
  { value: 15, label: "15 min" },
  { value: 30, label: "30 min" },
  { value: 60, label: "1 h" },
  { value: 120, label: "2 h" },
  { value: 240, label: "4 h" },
  { value: 480, label: "8 h" },
];

const ALLOWED_DURATIONS = DURATION_OPTIONS.map((o) => o.value);
const MIN_CLIENT_SEARCH_CHARS = 3;

type AppointmentFormProps = {
  editingId: number | null;
  /** Le RDV cliqué, déjà en mémoire dans le calendrier. Voir `AppointmentSeed`. */
  initialAppointment?: AppointmentSeed | null;
  initialStart?: Date;
  initialEnd?: Date;
  categories: Category[];
  statuses: Status[];
  // Parc et réservations de prêt, rendus par le serveur avec la page. Le
  // formulaire les redemandait à chaque ouverture.
  loanVehicles: LoanVehicle[];
  loanReservations: LoanReservationLite[];
  defaultDurationMins?: number;
  onClose: () => void;
  onSaved: () => void;
};

function clientDepuisSeed(seed: AppointmentSeed | null): Client | null {
  if (!seed?.clientId) return null;
  return {
    id: seed.clientId,
    firstName: seed.clientFirstName ?? "",
    lastName: seed.clientLastName ?? "",
    vehicles: seed.vehicleId
      ? [
          {
            id: seed.vehicleId,
            licensePlate: seed.vehicleLicensePlate ?? "",
            brand: seed.vehicleBrand ?? undefined,
            model: seed.vehicleModel ?? undefined,
          },
        ]
      : [],
  };
}

function dureeDepuisMinutes(mins: number, repli: number): number {
  const match =
    DURATION_OPTIONS.find((o) => o.value === mins) ??
    DURATION_OPTIONS.find((o) => o.value >= mins);
  return match?.value ?? repli;
}

function getDefaultCategoryId(categories: Category[]): number | "" {
  if (!categories.length) return "";
  const mechanic = categories.find((c) => c.code === "mechanic");
  return (mechanic ?? categories[0]).id;
}

export default function AppointmentForm({
  editingId,
  initialAppointment = null,
  initialStart,
  initialEnd,
  categories,
  statuses,
  loanVehicles,
  loanReservations,
  defaultDurationMins = 15,
  onClose,
  onSaved,
}: AppointmentFormProps) {
  // Le RDV en mémoire ne vaut que s'il est bien celui qu'on modifie.
  const seed = editingId != null && initialAppointment?.id === editingId ? initialAppointment : null;
  const seedType: "client" | "note" = seed?.appointmentType === "note" ? "note" : "client";

  // Le client choisi, avec ses véhicules. Il vient soit d'une recherche, soit —
  // en modification — d'un appel par identifiant ; en attendant cet appel, la
  // version partielle portée par le RDV (nom, et le seul véhicule du RDV) suffit à
  // afficher le formulaire. La liste complète des clients n'est plus téléchargée.
  const {
    clients: pickerClients,
    selected: selectedClient,
    setSelected: setSelectedClient,
    searching,
    search: handleClientSearch,
    loadById: loadClient,
  } = useClientSearch<Client>({ withVehicles: true, initialSelected: clientDepuisSeed(seed) });
  const [clientId, setClientId] = useState<number | "">(seed?.clientId ?? "");
  const [vehicleId, setVehicleId] = useState<number | "">(seed?.vehicleId ?? "");
  const [categoryId, setCategoryId] = useState<number | "">(
    seed ? (seed.categoryId ?? "") : getDefaultCategoryId(categories)
  );
  const [statusId, setStatusId] = useState<number | "">(
    seed ? (seed.statusId ?? "") : (statuses[0]?.id ?? "")
  );
  const [startDate, setStartDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [durationMins, setDurationMins] = useState(defaultDurationMins);
  const [prestation, setPrestation] = useState(seed?.prestation ?? "");
  const [appointmentType, setAppointmentType] = useState<"client" | "note">(seedType);
  const [clientSubType, setClientSubType] = useState<ClientSubType>(
    seedType === "client" && CLIENT_SUB_TYPES.includes(seed?.appointmentSubType as ClientSubType)
      ? (seed!.appointmentSubType as ClientSubType)
      : "reception"
  );
  const [loanVehicleId, setLoanVehicleId] = useState<number | "">(seed?.loanVehicleId ?? "");
  const [loanStartDate, setLoanStartDate] = useState(
    seed?.loanStartDate ? format(parseISO(seed.loanStartDate), "yyyy-MM-dd") : ""
  );
  const [loanEndDate, setLoanEndDate] = useState(
    seed?.loanEndDate ? format(parseISO(seed.loanEndDate), "yyyy-MM-dd") : ""
  );
  const [comment, setComment] = useState(seed?.comment ?? "");
  const [smsReminder, setSmsReminder] = useState(seed?.smsReminder ?? true);
  // Début du rendez-vous tel qu'il est enregistré (« yyyy-MM-dd HH:mm »), pour
  // savoir si la modification en cours le déplace. Modifier un rendez-vous
  // n'envoie rien au client, sauf s'il change de date ou d'heure.
  const [originalStart, setOriginalStart] = useState<string | null>(null);
  // Case « prévenir le client », montrée seulement quand le début a changé.
  // Nulle = pas encore touchée : elle suit alors « Notification du client ».
  const [notifyMove, setNotifyMove] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  // Avertissements rendus par l'API quand le rendez-vous est enregistré mais que la
  // notification n'est pas partie. Affichés dans un dialogue centré, par-dessus le
  // formulaire : c'est le seul endroit où le message sera lu à coup sûr, l'application
  // n'ayant aucun bandeau global pour le porter.
  //
  // Cet état existait déjà, pour un contrôle AVANT enregistrement qui n'a jamais été
  // branché — le dialogue était du code mort. Il sert maintenant à l'après.
  const [notificationWarnings, setNotificationWarnings] = useState<string[] | null>(null);
  const [showClientModal, setShowClientModal] = useState(false);
  const [showVehicleModal, setShowVehicleModal] = useState(false);
  // Fiches consultées depuis les boutons « i ». Nulles = fermées.
  const [infoClientId, setInfoClientId] = useState<number | null>(null);
  const [infoVehicleId, setInfoVehicleId] = useState<number | null>(null);

  const endDateTime = useMemo(() => {
    if (!startDate || !startTime) return null;
    const start = new Date(`${startDate}T${startTime}`);
    if (isNaN(start.getTime())) return null;
    return addMinutes(start, durationMins);
  }, [startDate, startTime, durationMins]);

  const dateMoved =
    editingId != null &&
    appointmentType === "client" &&
    originalStart !== null &&
    !!startDate &&
    !!startTime &&
    `${startDate} ${startTime}` !== originalStart;
  const notifyMoveChecked = notifyMove ?? smsReminder;

  const endDateStr = endDateTime ? format(endDateTime, "yyyy-MM-dd") : "";
  const endTimeStr = endDateTime ? format(endDateTime, "HH:mm") : "";

  useEffect(() => {
    if (initialStart) {
      setStartDate(format(initialStart, "yyyy-MM-dd"));
      setStartTime(format(initialStart, "HH:mm"));
    }
    if (initialEnd && initialStart) {
      const mins = differenceInMinutes(initialEnd, initialStart);
      setDurationMins(dureeDepuisMinutes(mins, DURATION_OPTIONS[0].value));
    } else if (!editingId) {
      // La durée par défaut arrive avec la page, lue des réglages par le serveur :
      // le formulaire refaisait un appel `/settings` pour retrouver la même valeur.
      setDurationMins(ALLOWED_DURATIONS.includes(defaultDurationMins) ? defaultDurationMins : 15);
    }
  }, [initialStart, initialEnd, editingId, defaultDurationMins]);

  useEffect(() => {
    if (categories.length && !categoryId) setCategoryId(getDefaultCategoryId(categories));
  }, [categories, categoryId]);

  // Même garde-fou pour le statut. Une note est enregistrée sans statut ni
  // catégorie ; en la repassant en rendez-vous client, la catégorie reprenait sa
  // valeur par défaut grâce à l'effet ci-dessus, mais le statut restait vide
  // alors que le menu déroulant AFFICHAIT sa première entrée — l'enregistrement
  // refusait alors un choix que l'utilisateur voyait pourtant fait.
  useEffect(() => {
    if (statuses.length && !statusId) setStatusId(statuses[0].id);
  }, [statuses, statusId]);

  // Fiche complète du client du RDV, demandée dès le montage.
  useEffect(() => {
    if (seed?.clientId) loadClient(seed.clientId);
    // Au montage seulement : le seed ne change pas pendant la vie du formulaire.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!editingId) return;
    fetch(`/api/proxy/appointments/${editingId}`)
      .then((r) => r.json())
      .then((apt) => {
        setClientId(apt.clientId ?? "");
        setVehicleId(apt.vehicleId ?? "");
        setCategoryId(apt.categoryId ?? "");
        setStatusId(apt.statusId ?? "");
        setPrestation(apt.prestation || "");
        const type: "client" | "note" = apt.appointmentType === "note" ? "note" : "client";
        setAppointmentType(type);
        if (type === "client" && CLIENT_SUB_TYPES.includes(apt.appointmentSubType)) {
          setClientSubType(apt.appointmentSubType as ClientSubType);
        }
        setLoanVehicleId(apt.loanVehicleId ?? "");
        setLoanStartDate(apt.loanStartDate ? format(parseISO(apt.loanStartDate), "yyyy-MM-dd") : "");
        setLoanEndDate(apt.loanEndDate ? format(parseISO(apt.loanEndDate), "yyyy-MM-dd") : "");
        const start = parseISO(apt.startTime);
        const end = parseISO(apt.endTime);
        setStartDate(format(start, "yyyy-MM-dd"));
        setStartTime(format(start, "HH:mm"));
        setOriginalStart(format(start, "yyyy-MM-dd HH:mm"));
        const mins = differenceInMinutes(end, start);
        setDurationMins(dureeDepuisMinutes(mins, DURATION_OPTIONS[DURATION_OPTIONS.length - 1].value));
        setComment(apt.comment || "");
        setSmsReminder(apt.smsReminder ?? true);
        if (apt.clientId) loadClient(apt.clientId);
      })
      .catch(() => {});
  }, [editingId, loadClient]);

  // Réservation de prêt liée au RDV en cours de modification : le contrat s'obtient
  // par l'identifiant de la RÉSERVATION, pas du rendez-vous. Absente sur un
  // nouveau RDV, la réservation n'existant qu'après enregistrement.
  const linkedReservationId = useMemo(() => {
    if (!editingId) return null;
    return loanReservations.find((r) => r.appointmentId === editingId)?.id ?? null;
  }, [loanReservations, editingId]);


  const vehicles = useMemo(() => selectedClient?.vehicles ?? [], [selectedClient]);

  // Rendez-vous existant : le client et le véhicule sont montrés dans deux
  // encarts d'information, à la place des listes de choix — on ouvre un
  // rendez-vous pour savoir qui vient et avec quoi, bien plus souvent que pour en
  // changer. Le client d'un rendez-vous existant ne se change pas (décision du
  // garage) ; « Changer de véhicule » rend la liste des véhicules de ce client.
  const [changingVehicle, setChangingVehicle] = useState(false);
  const showInfoCards = editingId != null && clientId !== "";
  const selectedVehicle = useMemo(
    () => (vehicleId === "" ? null : vehicles.find((v) => Number(v.id) === Number(vehicleId)) ?? null),
    [vehicles, vehicleId]
  );
  // Fiche complète reçue ? Le client tiré du rendez-vous en mémoire n'a que son
  // nom : tant que l'appel n'est pas revenu, on ne peut pas dire qu'il n'a ni
  // téléphone ni courriel.
  const clientCharge = selectedClient != null && "phone" in selectedClient;
  const adresseClient = useMemo(() => {
    const rue = selectedClient?.address?.trim() || "";
    const ville = [selectedClient?.postalCode, selectedClient?.city].filter(Boolean).join(" ");
    return rue || ville ? { rue, ville } : null;
  }, [selectedClient]);

  useEffect(() => {
    if (!vehicles.length) {
      if (!editingId) setVehicleId("");
      return;
    }
    if (editingId) return;
    const vid =
      vehicleId === "" || vehicleId === null || vehicleId === undefined ? null : Number(vehicleId);
    const currentVehicleInList = vid != null && vehicles.some((v) => Number(v.id) === vid);
    if (currentVehicleInList) return;
    setVehicleId(vehicles[0].id);
  }, [editingId, selectedClient, vehicles, vehicleId]);

  function handleClientCreated(newClient: Record<string, unknown>) {
    setShowClientModal(false);
    const id = typeof newClient?.id === "number" ? newClient.id : null;
    if (id == null) return;
    // La fiche rendue par la création suffit : un client neuf n'a pas de véhicule,
    // inutile de recharger quoi que ce soit.
    setSelectedClient({
      id,
      firstName: (newClient.firstName as string) ?? "",
      lastName: (newClient.lastName as string) ?? "",
      email: (newClient.email as string | undefined) ?? undefined,
      phone: (newClient.phone as string | undefined) ?? undefined,
      vehicles: [],
    });
    setClientId(id);
    setVehicleId("");
  }

  function handleVehicleCreated(record: Record<string, unknown>) {
    setShowVehicleModal(false);
    const id = typeof record?.id === "number" ? record.id : null;
    if (id == null) return;
    const nouveau = {
      id,
      licensePlate: (record.licensePlate as string) ?? "",
      brand: record.brand as string | undefined,
      model: record.model as string | undefined,
    };
    // On l'insère dans la fiche du client plutôt que de la recharger : un
    // aller-retour de plus n'apporterait rien.
    setSelectedClient((c) => (c ? { ...c, vehicles: [...(c.vehicles ?? []), nouveau] } : c));
    setVehicleId(id);
  }

  async function doSubmit() {
    const isNote = appointmentType === "note";
    const body: Record<string, unknown> = {
      clientId: isNote ? null : Number(clientId),
      vehicleId: isNote ? null : Number(vehicleId),
      categoryId: isNote ? null : Number(categoryId),
      statusId: isNote ? null : Number(statusId),
      prestation: prestation.trim() || null,
      appointmentType,
      appointmentSubType: appointmentType === "client" ? clientSubType : null,
      loanVehicleId:
        loanVehicleId !== "" && appointmentType !== "note" ? Number(loanVehicleId) : null,
      loanStartDate:
        loanVehicleId !== "" && appointmentType !== "note" ? loanStartDate : null,
      loanEndDate: loanVehicleId !== "" && appointmentType !== "note" ? (loanEndDate || null) : null,
      startTime: new Date(`${startDate}T${startTime}`).toISOString(),
      endTime: endDateTime!.toISOString(),
      comment: comment || null,
      smsReminder,
    };
    const isEdit = editingId != null;
    // L'API refait le contrôle : sans changement de début, aucun envoi.
    if (isEdit && dateMoved && notifyMoveChecked) body.notifyClient = true;
    const url = isEdit ? `/api/proxy/appointments/${editingId}` : "/api/proxy/appointments";
    const method = isEdit ? "PATCH" : "POST";
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const message = data.detail?.message ?? data.message ?? "Erreur lors de l'enregistrement";
      setError(message);
      return;
    }
    const saved = await res.json().catch(() => ({}));
    if (saved?.notificationWarning) {
      setNotificationWarnings([String(saved.notificationWarning)]);
      return;
    }
    onSaved();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotificationWarnings(null);
    const isNote = appointmentType === "note";
    if (!isNote && (!clientId || !vehicleId)) {
      setError("Veuillez sélectionner un client et un véhicule.");
      return;
    }
    if (!startDate || !startTime || !endDateTime) {
      setError("Veuillez remplir la date et l'heure.");
      return;
    }
    if (!isNote && (!categoryId || !statusId)) {
      setError("Veuillez sélectionner une catégorie et un statut.");
      return;
    }
    const hasLoan = loanVehicleId !== "" && appointmentType !== "note";
    if (hasLoan && !loanStartDate) {
      setError("Veuillez renseigner la date de début du prêt.");
      return;
    }
    // `loanReservations.clientId` est NOT NULL : sans client, la réservation ne
    // peut pas être créée et le prêt resterait invisible dans le calendrier de
    // flotte comme dans la liste. Mieux vaut le dire que d'échouer en silence.
    if (hasLoan && !clientId) {
      setError("Un prêt de véhicule doit être rattaché à un client : sélectionnez-le d'abord.");
      return;
    }
    setSaving(true);

    if (!editingId && appointmentType === "client" && clientId && selectedClient) {
      try {
        const [settingsRes, endpointsRes] = await Promise.all([
          fetch("/api/proxy/notifications/settings", { credentials: "include" }),
          fetch("/api/proxy/notifications/endpoints", { credentials: "include" }),
        ]);
        const settings = settingsRes.ok ? await settingsRes.json() : null;
        const endpoints = endpointsRes.ok ? await endpointsRes.json() : [];
        const activeEndpoints = Array.isArray(endpoints)
          ? endpoints.filter((ep: { active?: boolean }) => ep.active !== false)
          : [];
        const notificationsOn = settings?.notificationOnCreate === true;
        if (notificationsOn && activeEndpoints.length > 0) {
          const warnings: string[] = [];
          const hasEmail = (selectedClient.email ?? "").trim().length > 0;
          const hasPhone = (selectedClient.phone ?? "").trim().length > 0;
          for (const ep of activeEndpoints) {
            if (ep.type === "email" && !hasEmail)
              warnings.push("L'email ne sera pas envoyé : le client n'a pas d'adresse email.");
            if (ep.type === "sms" && !hasPhone)
              warnings.push("Le SMS ne sera pas envoyé : le client n'a pas de numéro de téléphone.");
          }
          if (warnings.length > 0) {
            setSaving(false);
            setNotificationWarnings(warnings);
            return;
          }
        }
      } catch {
        // ignore
      }
    }

    await doSubmit();
  }

  async function handleDelete() {
    if (!editingId) return;
    if (!confirm("Supprimer ce rendez-vous ?")) return;
    setDeleting(true);
    setError("");
    const res = await fetch(`/api/proxy/appointments/${editingId}`, { method: "DELETE" });
    setDeleting(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.detail?.message ?? data.message ?? "Erreur lors de la suppression");
      return;
    }
    onSaved();
  }


  const sortedCategories = [...categories].sort((a, b) =>
    a.code === "mechanic" ? -1 : b.code === "mechanic" ? 1 : 0
  );

  // Période du prêt : ses dates si elles sont saisies, sinon le jour du
  // rendez-vous — c'est lui qui devient le début du prêt au choix du véhicule.
  const loanPeriode = useMemo(() => {
    const debut = loanStartDate || startDate;
    return debut ? periodeEnJours(debut, loanEndDate) : null;
  }, [loanStartDate, loanEndDate, startDate]);

  // Conflit de chaque véhicule avec cette période — et non plus « a un prêt en
  // cours aujourd'hui », qui interdisait de réserver un véhicule sorti pour une
  // date où il serait rentré.
  const loanConflicts = useMemo(() => {
    const parVehicule = new Map<number, LoanConflict>();
    if (!loanPeriode) return parVehicule;
    for (const lv of loanVehicles) {
      const c = loanConflict(
        loanReservations,
        lv.id,
        loanPeriode.start,
        loanPeriode.end,
        (r) => editingId !== null && r.appointmentId === editingId
      );
      if (c) parVehicule.set(lv.id, c);
    }
    return parVehicule;
  }, [loanVehicles, loanReservations, loanPeriode, editingId]);

  const selectedLoanConflict =
    loanVehicleId !== "" ? loanConflicts.get(loanVehicleId) ?? null : null;

  // Les véhicules de prêt inactifs ne sont plus proposés, sauf celui déjà
  // affecté au rendez-vous en cours de modification : le retirer viderait le
  // select et ferait perdre le prêt existant à l'enregistrement.
  const selectableLoanVehicles = useMemo(
    () => loanVehicles.filter((lv) => lv.active !== false || lv.id === loanVehicleId),
    [loanVehicles, loanVehicleId]
  );

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-2xl flex flex-col max-h-[90vh]">
          <DialogHeader>
            <DialogTitle>{editingId ? "Modifier le rendez-vous" : "Nouveau rendez-vous"}</DialogTitle>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="px-6 py-4 space-y-5 overflow-y-auto flex-1 min-h-0">
            {/* Type tabs + sous-type client */}
            <div className="flex items-center justify-center gap-10 flex-wrap">
              <div className="inline-flex p-1 rounded-lg bg-secondary">
                {APPOINTMENT_TYPES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setAppointmentType(t)}
                    className={cn(
                      "px-4 py-1.5 rounded-md text-sm font-medium transition-all",
                      appointmentType === t
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {APPOINTMENT_TYPE_LABELS[t]}
                  </button>
                ))}
              </div>
              {appointmentType === "client" && (
                <div className="inline-flex p-1 rounded-lg bg-secondary">
                  {CLIENT_SUB_TYPES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setClientSubType(s)}
                      className={cn(
                        "px-4 py-1.5 rounded-md text-sm font-medium transition-all",
                        clientSubType === s
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {CLIENT_SUB_TYPE_LABELS[s]}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {appointmentType !== "note" && (
              <section className="rounded-lg border bg-card">
                <header className="px-4 py-2 border-b bg-secondary/40 rounded-t-lg">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Client &amp; véhicule
                  </h3>
                </header>
                <div className="p-4 space-y-3">
                  {showInfoCards && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="rounded-md border bg-secondary/20 p-3 min-w-0">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              <User className="h-3.5 w-3.5" />
                              Client
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => setInfoClientId(Number(clientId))}
                            >
                              <Info className="h-3.5 w-3.5" />
                              Fiche
                            </Button>
                          </div>
                          <p className="text-sm font-semibold break-words">
                            {[selectedClient?.lastName, selectedClient?.firstName].filter(Boolean).join(" ") || "—"}
                          </p>
                          <div className="mt-1.5 space-y-1 text-sm">
                            {selectedClient?.phone && (
                              <a
                                href={`tel:${selectedClient.phone}`}
                                className="flex items-center gap-2 hover:text-primary"
                              >
                                <Phone className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                <span className="tabular-nums">{telephoneLisible(selectedClient.phone)}</span>
                              </a>
                            )}
                            {selectedClient?.email && (
                              <a
                                href={`mailto:${selectedClient.email}`}
                                className="flex items-center gap-2 min-w-0 hover:text-primary"
                              >
                                <Mail className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                <span className="truncate">{selectedClient.email}</span>
                              </a>
                            )}
                            {adresseClient && (
                              <p className="flex items-start gap-2">
                                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                <span className="break-words">
                                  {adresseClient.rue && <>{adresseClient.rue}<br /></>}
                                  {adresseClient.ville}
                                </span>
                              </p>
                            )}
                            {clientCharge && !selectedClient?.phone && !selectedClient?.email && (
                              // Sans l'un ni l'autre, aucune notification ne peut partir.
                              <p className="text-xs text-amber-700">Ni téléphone ni courriel sur la fiche.</p>
                            )}
                          </div>
                        </div>

                        <div className="rounded-md border bg-secondary/20 p-3 min-w-0">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              <Car className="h-3.5 w-3.5" />
                              Véhicule
                            </span>
                            {selectedVehicle && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => setInfoVehicleId(Number(vehicleId))}
                              >
                                <Info className="h-3.5 w-3.5" />
                                Fiche
                              </Button>
                            )}
                          </div>
                          {selectedVehicle ? (
                            <>
                              <p className="text-sm font-semibold break-words">
                                {[selectedVehicle.brand, selectedVehicle.model].filter(Boolean).join(" ") || "—"}
                                {selectedVehicle.type && (
                                  <span className="ml-1.5 font-normal text-muted-foreground">
                                    {selectedVehicle.type}
                                  </span>
                                )}
                              </p>
                              <p className="mt-1.5">
                                <span className="inline-block rounded border border-foreground/30 bg-card px-2 py-0.5 font-mono text-sm font-semibold tracking-wide">
                                  {selectedVehicle.licensePlate || "—"}
                                </span>
                              </p>
                              <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-xs">
                                {selectedVehicle.vin && (
                                  <>
                                    <dt className="text-muted-foreground">N° de série</dt>
                                    <dd className="font-mono break-all">{selectedVehicle.vin}</dd>
                                  </>
                                )}
                                {selectedVehicle.registrationDate && (
                                  <>
                                    <dt className="text-muted-foreground">Mise en circulation</dt>
                                    <dd>{format(parseISO(selectedVehicle.registrationDate), "dd/MM/yyyy")}</dd>
                                  </>
                                )}
                                {selectedVehicle.mileage != null && (
                                  <>
                                    <dt className="text-muted-foreground">Kilométrage</dt>
                                    <dd className="tabular-nums">
                                      {selectedVehicle.mileage.toLocaleString("fr-FR")} km
                                    </dd>
                                  </>
                                )}
                              </dl>
                            </>
                          ) : (
                            <p className="text-sm text-muted-foreground">Aucun véhicule sur ce rendez-vous.</p>
                          )}
                          {!changingVehicle && (
                            <button
                              type="button"
                              onClick={() => setChangingVehicle(true)}
                              className="mt-2 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                            >
                              Changer de véhicule
                            </button>
                          )}
                        </div>
                      </div>
                  )}
                  {!showInfoCards && (
                  <div className="flex gap-2 min-w-0">
                    <div className="flex-1 min-w-0">
                      <ClientPicker
                        clients={pickerClients}
                        value={clientId}
                        onChange={(c) => {
                          setSelectedClient(c);
                          setClientId(c?.id ?? "");
                          // Le premier véhicule du client suit le choix ; sans client,
                          // il n'y a plus de véhicule à proposer.
                          setVehicleId(c?.vehicles?.[0]?.id ?? "");
                        }}
                        label={(c) => `${c.lastName} ${c.firstName}`}
                        // Recherche côté serveur : elle accepte nom ou prénom dans
                        // n'importe quel ordre, et aussi téléphone, ville, email.
                        onSearch={handleClientSearch}
                        searching={searching}
                        minChars={MIN_CLIENT_SEARCH_CHARS}
                        placeholder="Rechercher un client (min. 3 caractères)..."
                        emptyLabel="Aucun client trouvé"
                        inputClassName="truncate"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => setShowClientModal(true)}
                      title="Ajouter un client"
                      aria-label="Ajouter un client"
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={!selectedClient}
                      onClick={() => setInfoClientId(Number(clientId))}
                      title="Voir la fiche du client"
                      aria-label="Voir la fiche du client"
                    >
                      <Info className="h-4 w-4" />
                    </Button>
                  </div>
                  )}

                  {(!showInfoCards || changingVehicle) && (
                  <div className="flex items-center gap-3 min-w-0">
                    <Label className="text-sm shrink-0">Véhicule</Label>
                    <select
                      value={vehicleId}
                      onChange={(e) => setVehicleId(e.target.value ? Number(e.target.value) : "")}
                      disabled={!selectedClient}
                      className="flex h-9 flex-1 min-w-0 rounded-md border border-input bg-card px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 truncate"
                    >
                      <option value="">— Choisir un véhicule —</option>
                      {vehicles.map((v) => (
                        <option key={v.id} value={v.id}>
                          {[v.brand, v.model].filter(Boolean).join(" ")
                            ? `${[v.brand, v.model].filter(Boolean).join(" ")} - ${v.licensePlate}`
                            : v.licensePlate}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="shrink-0"
                      disabled={!selectedClient}
                      onClick={() => setShowVehicleModal(true)}
                      title="Ajouter un véhicule"
                      aria-label="Ajouter un véhicule"
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="shrink-0"
                      disabled={!vehicleId}
                      onClick={() => setInfoVehicleId(Number(vehicleId))}
                      title="Voir la fiche du véhicule"
                      aria-label="Voir la fiche du véhicule"
                    >
                      <Info className="h-4 w-4" />
                    </Button>
                  </div>
                  )}
                </div>
              </section>
            )}

            {appointmentType !== "note" && (
              <section className="rounded-lg border bg-card overflow-hidden">
                <header className="px-4 py-2 border-b bg-secondary/40">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Opération
                  </h3>
                </header>
                <div className="p-4 space-y-3">
                  <div>
                    <Label htmlFor="prestation" className="mb-1.5 block">
                      Prestation
                    </Label>
                    <Input
                      id="prestation"
                      type="text"
                      maxLength={255}
                      value={prestation}
                      onChange={(e) => setPrestation(e.target.value)}
                      placeholder="Affichée dans le bloc calendrier"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      {sortedCategories.map((c) => (
                        <label
                          key={c.id}
                          className="flex items-center gap-2 cursor-pointer text-sm"
                        >
                          <input
                            type="radio"
                            name="category"
                            checked={categoryId === c.id}
                            onChange={() => setCategoryId(c.id)}
                            className="h-4 w-4 accent-primary"
                          />
                          <span
                            className="inline-block h-3 w-3 rounded-sm"
                            style={{ background: c.color }}
                          />
                          {libelleReferentiel(c.label, appointmentCategoryLabels, c.code)}
                        </label>
                      ))}
                    </div>
                    <div>
                      <Label className="mb-1.5 block">Statut</Label>
                      <select
                        value={statusId}
                        onChange={(e) => setStatusId(Number(e.target.value))}
                        className="flex h-9 w-full rounded-md border border-input bg-card px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {statuses.map((s) => (
                          <option key={s.id} value={s.id}>
                            {libelleReferentiel(s.label, appointmentStatusLabels, s.code)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              </section>
            )}

            <section className="rounded-lg border bg-card overflow-hidden">
              <header className="px-4 py-2 border-b bg-secondary/40">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Date et heure
                </h3>
              </header>
              <div className="p-4 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="mb-1.5 block text-xs">Date début *</Label>
                    <Input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-xs">Date fin</Label>
                    <Input
                      type="date"
                      value={endDateStr}
                      readOnly
                      tabIndex={-1}
                      className="bg-secondary cursor-default"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="mb-1.5 block text-xs">Heure début *</Label>
                    <Input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-xs">Durée</Label>
                    <select
                      value={durationMins}
                      onChange={(e) => setDurationMins(Number(e.target.value))}
                      className="flex h-9 w-full rounded-md border border-input bg-card px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {DURATION_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {endTimeStr && (
                  <p className="text-xs text-muted-foreground">
                    Fin : {endDateStr} à {endTimeStr}
                  </p>
                )}
                {dateMoved && (
                  <label className="flex cursor-pointer items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <input
                      type="checkbox"
                      checked={notifyMoveChecked}
                      onChange={(e) => setNotifyMove(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-primary"
                    />
                    <span>
                      Le rendez-vous change de date ou d&apos;heure : envoyer un SMS au client
                      pour le prévenir du nouveau créneau
                    </span>
                  </label>
                )}
              </div>
            </section>

            {appointmentType !== "note" && (
              <section className="rounded-lg border bg-card overflow-hidden">
                <header className="px-4 py-2 border-b bg-secondary/40">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Véhicule de prêt
                  </h3>
                </header>
                <div className="p-4 space-y-3">
                  <select
                    value={loanVehicleId}
                    onChange={(e) => {
                      const v = e.target.value ? Number(e.target.value) : "";
                      setLoanVehicleId(v);
                      if (!v) {
                        setLoanStartDate("");
                        setLoanEndDate("");
                      } else if (startDate) {
                        setLoanStartDate(startDate);
                        setLoanEndDate("");
                      }
                    }}
                    className="flex h-9 w-full rounded-md border border-input bg-card px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">Pas de prêt</option>
                    {selectableLoanVehicles.map((lv) => {
                      const conflict = loanConflicts.get(lv.id) ?? null;
                      return (
                        <option
                          key={lv.id}
                          value={lv.id}
                          disabled={loanVehicleBlocked(conflict, loanPeriode?.end ?? null)}
                        >
                          {lv.uniqueNumber} — {lv.licensePlate}{" "}
                          {[lv.brand, lv.model].filter(Boolean).join(" ") || ""}
                          {conflict ? ` (${conflict.label})` : ""}
                          {lv.active === false ? " (inactif)" : ""}
                        </option>
                      );
                    })}
                  </select>
                  {loanVehicleId !== "" && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="mb-1.5 block text-xs">Début prêt</Label>
                        <Input
                          type="date"
                          value={loanStartDate}
                          onChange={(e) => setLoanStartDate(e.target.value)}
                        />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 mb-1.5">
                          <Label className="text-xs">Fin prêt</Label>
                          {!loanEndDate && (
                            <span className="text-xs font-medium text-amber-600">en cours</span>
                          )}
                        </div>
                        <div className="flex gap-1">
                          <Input
                            type="date"
                            value={loanEndDate}
                            onChange={(e) => setLoanEndDate(e.target.value)}
                            className="flex-1"
                          />
                          {loanEndDate && (
                            <button
                              type="button"
                              onClick={() => setLoanEndDate("")}
                              className="px-2 rounded-md border border-input bg-card text-muted-foreground hover:text-foreground hover:bg-accent transition-colors text-sm"
                              title="Effacer la date de fin"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  {linkedReservationId && (
                    <a
                      href={`/api/proxy/loanReservations/${linkedReservationId}/contract-pdf`}
                      download={`contrat-pret-${linkedReservationId}.pdf`}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Contrat de prêt (PDF)
                    </a>
                  )}
                  {selectedLoanConflict && (
                    <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      {selectedLoanConflict.message}
                    </p>
                  )}
                  {!linkedReservationId && loanVehicleId !== "" && (
                    // La réservation n'existe qu'après enregistrement : proposer le
                    // contrat avant serait un lien mort.
                    <p className="text-xs text-muted-foreground">
                      Le contrat de prêt sera disponible après enregistrement.
                    </p>
                  )}
                </div>
              </section>
            )}

            <section className="rounded-lg border bg-card overflow-hidden">
              <header className="px-4 py-2 border-b bg-secondary/40">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Commentaire {appointmentType === "client" && "& notification"}
                </h3>
              </header>
              <div className="p-4 space-y-3">
                <Textarea
                  id="comment"
                  value={comment}
                  onChange={(e) => setComment(e.target.value.slice(0, COMMENT_MAX_LENGTH))}
                  rows={3}
                  maxLength={COMMENT_MAX_LENGTH}
                  placeholder={
                    appointmentType === "note"
                      ? "Texte de la note, affiché dans le calendrier..."
                      : "Commentaire interne..."
                  }
                />
                <div className="text-right text-xs text-muted-foreground tabular-nums">
                  {comment.length} / {COMMENT_MAX_LENGTH}
                </div>
                {appointmentType === "client" && (
                  <div className="flex items-center justify-between rounded-md border bg-secondary/30 px-3 py-2">
                    <span className="text-sm font-medium">Notification du client</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={smsReminder}
                      onClick={() => setSmsReminder(!smsReminder)}
                      className={cn(
                        "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
                        smsReminder ? "bg-primary" : "bg-muted-foreground/30"
                      )}
                    >
                      <span
                        className={cn(
                          "inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform",
                          smsReminder ? "translate-x-5" : "translate-x-0.5"
                        )}
                      />
                    </button>
                  </div>
                )}
              </div>
            </section>

            {error && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                {error}
              </div>
            )}
          </form>

          <DialogFooter className="gap-2">
            {editingId && (
              <Button
                type="button"
                variant="destructive"
                onClick={handleDelete}
                disabled={deleting}
                className="mr-auto"
              >
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                Supprimer
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" onClick={handleSubmit} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {editingId ? "Enregistrer" : "Créer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Issue de la notification, après enregistrement. Fermer le dialogue ferme
          aussi le formulaire : le rendez-vous est créé, il n'y a plus rien à y faire. */}
      {notificationWarnings && notificationWarnings.length > 0 && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) {
              setNotificationWarnings(null);
              onSaved();
            }
          }}
        >
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600" />
                Notification non envoyée
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3 px-6 py-4">
              <p className="text-sm font-medium">Le rendez-vous est bien enregistré.</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {notificationWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                Seule la notification au client a échoué. Le détail est conservé dans
                Administration → Journaux.
              </p>
            </div>
            <DialogFooter>
              <Button
                onClick={() => {
                  setNotificationWarnings(null);
                  onSaved();
                }}
              >
                J&apos;ai compris
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {showClientModal && (
        <Dialog open onOpenChange={(o) => !o && setShowClientModal(false)}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Nouveau client</DialogTitle>
            </DialogHeader>
            <div className="px-6 py-4">
              <ClientForm
                onSaved={handleClientCreated}
                onClose={() => setShowClientModal(false)}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Un véhicule appartient à un client : le bouton reste inerte tant qu'aucun
          n'est choisi, et le propriétaire est prérempli. */}
      <VehicleFormModal
        open={showVehicleModal}
        onClose={() => setShowVehicleModal(false)}
        onSaved={handleVehicleCreated}
        defaultClientId={typeof clientId === "number" ? clientId : undefined}
      />

      {/* Consultation seule : `hideEdit` retire le bouton « Modifier », qui
          navigue vers la fiche et ferait perdre le rendez-vous en cours. */}
      {/* « Modifier » mène à la fiche et quitte le formulaire : masqué pendant une
          saisie, offert depuis les encarts d'un rendez-vous existant, où l'on
          vient consulter. */}
      <ClientModal clientId={infoClientId} onClose={() => setInfoClientId(null)} hideEdit={!showInfoCards} />
      <VehicleModal vehicleId={infoVehicleId} onClose={() => setInfoVehicleId(null)} hideEdit={!showInfoCards} />
    </>
  );
}
