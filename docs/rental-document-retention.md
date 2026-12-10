# Custodia digital de alquileres

Los archivos se almacenan de forma privada y el acceso administrativo requiere una función autorizada y auditada. El cierre de custodia no elimina el archivo ni implica que se haya devuelto un objeto físico.

La eliminación es deliberada, no automática. Antes de habilitarla, BRIZ debe fijar su plazo en el documento privado de Firestore `settings/rental_document_retention`, campo entero `retentionDays` (entre 1 y 3650 días). No se establece un plazo por defecto: mientras no exista una política válida, la eliminación se rechaza. La fecha de inicio del plazo es el cierre de la custodia digital.

Una vez transcurrido el plazo, únicamente un administrador activo puede llamar a `deleteRentalCustodyDocument` indicando `rentalId`, `confirmed: true` y un motivo sin números de identidad. El sistema registra la solicitud y el resultado, impide nuevas lecturas durante la eliminación y permite reintentar si se interrumpe. Se conserva el historial de auditoría sin el archivo. BRIZ debe determinar y configurar el plazo apropiado antes del despliegue; esta implementación no afirma que un número concreto cumpla sus obligaciones.
