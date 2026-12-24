-- Status picture (9 Dec 2026) lock-down: the same as every ops table (browser roles get nothing, the app role gets one
-- policy), plus the bounds drizzle-kit can't express (private/runner/pictures.ts): a JPEG of at most 2 MiB, an error
-- line of at most 300 characters.
alter table ops.status_pictures enable row level security;--> statement-breakpoint
revoke all on ops.status_pictures from anon, authenticated;--> statement-breakpoint
grant select, insert, update, delete on ops.status_pictures to ops_app;--> statement-breakpoint
create policy ops_app_all on ops.status_pictures for all to ops_app using (true) with check (true);--> statement-breakpoint
alter table ops.status_pictures add constraint status_pictures_image_check check (image is null or octet_length(image) <= 2097152);--> statement-breakpoint
alter table ops.status_pictures add constraint status_pictures_error_check check (error is null or char_length(error) <= 300);
