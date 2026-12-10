# Custodia digital de alquileres

Los archivos se almacenan de forma privada y el acceso administrativo requiere una función autorizada y auditada. El cierre de custodia no elimina el archivo ni implica que se haya devuelto un objeto físico.

La eliminación es deliberada, no automática. El plazo acordado es de 30 días desde el cierre de la custodia digital. Si BRIZ establece un plazo mayor, puede configurar el documento privado de Firestore `settings/rental_document_retention`, campo entero `retentionDays` (entre 30 y 3650 días). Una configuración inválida bloquea la eliminación.

Una vez transcurrido el plazo, únicamente un administrador activo puede eliminar el archivo desde el detalle del alquiler o llamar a `deleteRentalCustodyDocument` indicando `rentalId`, `confirmed: true` y un motivo sin números de identidad. El sistema registra la solicitud y el resultado, impide nuevas lecturas durante la eliminación y permite reintentar si se interrumpe. Se conserva el historial de auditoría sin el archivo.
