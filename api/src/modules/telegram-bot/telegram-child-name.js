import { formatPersonName } from "../../../../shared/person-name.js";

// Telegram uses the child's first name and surname; CRM full-name formatting
// remains shared and includes the patronymic where needed elsewhere.
export function telegramChildName(person) {
  return formatPersonName({
    firstName: person?.firstName ?? person?.first_name ?? person?.clientFirstName ?? person?.client_first_name,
    lastName: person?.lastName ?? person?.last_name ?? person?.clientLastName ?? person?.client_last_name
  });
}
