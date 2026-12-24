-- Watchbell status picture: the same value checks as the cloud migration 0070 (a JPEG of at most 2 MiB, an error line of at most 300 characters).
alter table ops.status_pictures add constraint status_pictures_image_check check (image is null or octet_length(image) <= 2097152);--> statement-breakpoint
alter table ops.status_pictures add constraint status_pictures_error_check check (error is null or char_length(error) <= 300);
