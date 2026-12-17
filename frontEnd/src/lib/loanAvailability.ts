/**
 * Disponibilité d'un véhicule de prêt sur une période — même règle que l'API
 * (`backEnd/app/services/loan_availability.py`), qui reste seule à trancher à
 * l'enregistrement. Ce module ne sert qu'à griser les véhicules dans les listes.
 *
 * Une réservation occupe son véhicule de son début à sa fin, ou **sans limite**
 * quand la date de fin manque : un véhicule sorti sans date de retour ne peut pas
 * être choisi pour une date postérieure à son départ.
 *
 * Les dates sont comparées telles que l'API les rend (ISO en « Z », qui est la
 * valeur stockée) : un prêt saisi depuis un rendez-vous occupe ses jours entiers,
 * de 00:00 à 23:59:59. Les jours affichés sont donc lus dans la chaîne ISO, sans
 * conversion de fuseau — convertir ferait glisser un retour du 22 au 23.
 */

export type LoanReservationPeriod = {
  id: number;
  loanVehicleId: number;
  startDate: string;
  endDate: string | null;
  appointmentId?: number | null;
};

export type LoanConflict = {
  reservation: LoanReservationPeriod;
  /** Le véhicule est déjà sorti au début de la période demandée. */
  atStart: boolean;
  /** Suffixe de l'option dans la liste des véhicules. */
  label: string;
  /** Phrase complète, sous les champs de date. */
  message: string;
};

/** Période d'un prêt saisi depuis un rendez-vous : des jours entiers. */
export function periodeEnJours(debut: string, fin: string): { start: Date; end: Date | null } {
  return {
    start: new Date(`${debut}T00:00:00.000Z`),
    end: fin ? new Date(`${fin}T23:59:59.999Z`) : null,
  };
}

function jourMois(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/**
 * La première réservation du véhicule qui chevauche la période, ou null.
 * `ignore` écarte la réservation en cours de modification.
 */
export function loanConflict(
  reservations: LoanReservationPeriod[],
  loanVehicleId: number,
  start: Date,
  end: Date | null,
  ignore?: (r: LoanReservationPeriod) => boolean
): LoanConflict | null {
  const debut = start.getTime();
  const fin = end ? end.getTime() : Infinity;
  if (Number.isNaN(debut)) return null;

  const enConflit = reservations
    .filter((r) => r.loanVehicleId === loanVehicleId && !(ignore && ignore(r)))
    .filter((r) => {
      const rDebut = new Date(r.startDate).getTime();
      const rFin = r.endDate ? new Date(r.endDate).getTime() : Infinity;
      // Bornes strictes : partir à l'instant d'un retour n'est pas un chevauchement.
      return rDebut < fin && debut < rFin;
    })
    .sort((a, b) => a.startDate.localeCompare(b.startDate));

  const r = enConflit[0];
  if (!r) return null;

  if (new Date(r.startDate).getTime() > debut) {
    const jour = jourMois(r.startDate);
    return {
      reservation: r,
      atStart: false,
      label: `réservé à partir du ${jour}`,
      message: `Ce véhicule est réservé à partir du ${jour} : indiquez une date de fin antérieure, ou choisissez un autre véhicule.`,
    };
  }
  if (!r.endDate) {
    const jour = jourMois(r.startDate);
    return {
      reservation: r,
      atStart: true,
      label: "prêté, retour non renseigné",
      message: `Ce véhicule est sorti depuis le ${jour} et sa date de retour n'est pas renseignée. Renseignez-la sur le prêt en cours, ou choisissez un autre véhicule.`,
    };
  }
  const jour = jourMois(r.endDate);
  return {
    reservation: r,
    atStart: true,
    label: `prêté jusqu'au ${jour}`,
    message: `Ce véhicule est déjà prêté jusqu'au ${jour}.`,
  };
}

/**
 * Faut-il griser le véhicule dans la liste ?
 *
 * Oui s'il est sorti au début de la période, ou si la période demandée a une fin
 * et chevauche une réservation. Sans date de fin saisie, un véhicule seulement
 * réservé plus tard reste choisissable : la date de fin se saisit après le
 * véhicule, et c'est elle qui dira s'il y a chevauchement — le message s'affiche
 * alors sous les dates, et l'API refuse l'enregistrement.
 */
export function loanVehicleBlocked(conflict: LoanConflict | null, end: Date | null): boolean {
  if (!conflict) return false;
  return conflict.atStart || end !== null;
}
