import {postgresImages} from "../image-store.js";
import {lockSalon,enqueue} from "../appointment-lifecycle.js";
import {pgCapacity,checkPgVisit} from "../capacity.js";
import {ACTIVE_VISIT_STATUSES,APPOINTMENT_SLOT_INTERVAL_MINUTES,validateTransition} from "../scheduling.js";
import pg from "pg";
import { databasePoolOptions } from "../config.js";

export function createRepositories(databaseUrl, options = {}) {
  const pool = new pg.Pool({ ...databasePoolOptions(databaseUrl), ...options });
  let postgisInstalled;

  async function transaction(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function requireBranchOwner(client, salonId, actorId, branchId = null, { create = false } = {}) {
    const membership = await client.query(
      `SELECT branch_id FROM salon_members
       WHERE salon_id=$1 AND user_id=$2 AND role='owner'
       ${create ? "AND branch_id IS NULL" : ""}
       FOR SHARE`,
      [salonId, actorId],
    );
    if (!membership.rowCount || (membership.rows[0].branch_id && membership.rows[0].branch_id !== branchId)) {
      const error = new Error("Forbidden for branch");
      error.status = 403;
      throw error;
    }
  }

  async function lockBooking(db,id) {
    const {rows:[booking]}=await db.query("SELECT salon_id FROM appointments WHERE id=$1",[id]);
    if (booking) await lockSalon(db,booking.salon_id);
  }

  async function availableAppointmentSlots(executor, {
    salonId, branchId = null, serviceIds, barberId = null, date, excludeAppointmentId = null, booked = [],
  }, validatedServices) {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const parsedDate = new Date(`${date || ""}T00:00:00.000Z`);
    if (!uuidPattern.test(salonId) || !Array.isArray(serviceIds) || serviceIds.length === 0
      || serviceIds.some((id) => !uuidPattern.test(id)) || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")
      || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      const error = new Error("salonId, serviceIds and a valid date are required");
      error.status = 400;
      throw error;
    }
    if (new Set(serviceIds).size !== serviceIds.length) {
      const error = new Error("Duplicate services are not allowed");
      error.status = 400;
      throw error;
    }

    const services = validatedServices ?? await executor.query(
      "SELECT id,duration_minutes,branch_id FROM services WHERE salon_id=$1 AND id=ANY($2::uuid[]) AND active=true",
      [salonId, serviceIds],
    );
    if (services.rowCount !== serviceIds.length) {
      const error = new Error("Service not found or inactive in salon");
      error.status = 400;
      throw error;
    }
    const serviceBranches = [...new Set(services.rows.map((service) => service.branch_id).filter(Boolean))];
    if (serviceBranches.length > 1 || (serviceBranches.length && services.rows.some((service) => !service.branch_id))) {
      const error = new Error("Services span multiple branches");
      error.status = 400;
      throw error;
    }
    if (branchId && serviceBranches.length && serviceBranches[0] !== branchId) {
      const error = new Error("Service is not available at this branch");
      error.status = 400;
      throw error;
    }
    const effectiveBranchId = branchId || serviceBranches[0] || null;
    if (effectiveBranchId && !uuidPattern.test(effectiveBranchId)) {
      const error = new Error("Invalid branch");
      error.status = 400;
      throw error;
    }
    if (barberId && !uuidPattern.test(barberId)) {
      const error = new Error("Invalid barber");
      error.status = 400;
      throw error;
    }
    const context = await executor.query(
      `SELECT CASE WHEN $2::uuid IS NULL THEN salon.timezone
                   WHEN branch.id IS NOT NULL THEN branch.timezone
                   ELSE NULL END AS timezone
       FROM salons salon
       LEFT JOIN salon_branches branch ON branch.id=$2 AND branch.salon_id=salon.id
       WHERE salon.id=$1`,
      [salonId, effectiveBranchId],
    );
    if (!context.rowCount || (effectiveBranchId && !context.rows[0].timezone)) {
      const error = new Error("Salon or branch not found");
      error.status = 404;
      throw error;
    }
    const durationMinutes = services.rows.reduce((total, service) => total + Number(booked.find(x=>x.id===service.id)?.durationMinutes??service.duration_minutes), 0);
    const result = await executor.query(
      `WITH request AS (
         SELECT $1::uuid AS salon_id,$2::uuid AS branch_id,$3::date-offset_days AS booking_date,
                $4::uuid[] AS service_ids,$5::integer AS duration_minutes,$6::uuid AS barber_id,
                $7::text AS timezone,$8::uuid AS exclude_appointment_id FROM generate_series(0,1) offset_days
       ),
      operating_hours AS (
        SELECT request.booking_date,request.salon_id,request.branch_id,hours.opens_at,hours.closes_at
        FROM request
        JOIN salon_working_hours hours
          ON hours.salon_id=request.salon_id
         AND hours.weekday=EXTRACT(DOW FROM request.booking_date)::integer
        WHERE hours.branch_id IS NOT DISTINCT FROM request.branch_id
           OR (hours.branch_id IS NULL AND request.branch_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM salon_working_hours branch_hours
             WHERE branch_hours.salon_id=request.salon_id
               AND branch_hours.branch_id=request.branch_id
           ))
        UNION ALL
        SELECT request.booking_date,request.salon_id,request.branch_id,time '00:00',time '23:59'
        FROM request
        WHERE NOT EXISTS (
          SELECT 1 FROM salon_working_hours hours
          WHERE hours.salon_id=request.salon_id
            AND (
              hours.branch_id IS NOT DISTINCT FROM request.branch_id
              OR (hours.branch_id IS NULL AND request.branch_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM salon_working_hours branch_hours
                WHERE branch_hours.salon_id=request.salon_id
                  AND branch_hours.branch_id=request.branch_id
              ))
            )
        )
      ),
       candidates AS (
         SELECT barber.id AS barber_id,barber.name AS barber_name,
               (request.booking_date+GREATEST(sched.starts_at,operating_hours.opens_at)) AT TIME ZONE request.timezone AS opens_at,
               LEAST(request.booking_date+sched.ends_at+(sched.ends_at<sched.starts_at)::int*interval '1 day',
                     request.booking_date+operating_hours.closes_at+(operating_hours.closes_at<operating_hours.opens_at)::int*interval '1 day') AT TIME ZONE request.timezone AS closes_at,
                request.duration_minutes,request.service_ids
         FROM request
        JOIN operating_hours ON operating_hours.booking_date=request.booking_date
         JOIN barbers barber ON barber.salon_id=request.salon_id AND barber.active=true
         JOIN barber_schedules sched ON sched.barber_id=barber.id
         WHERE sched.weekday=EXTRACT(DOW FROM request.booking_date)::integer
           AND (request.branch_id IS NULL OR barber.branch_id IS NULL OR barber.branch_id=request.branch_id)
           AND (request.barber_id IS NULL OR barber.id=request.barber_id)
           AND (
             NOT EXISTS (SELECT 1 FROM barber_services skill WHERE skill.barber_id=barber.id)
             OR NOT EXISTS (
               SELECT 1 FROM unnest(request.service_ids) wanted(service_id)
               WHERE NOT EXISTS (
                 SELECT 1 FROM barber_services skill
                 WHERE skill.barber_id=barber.id AND skill.service_id=wanted.service_id
               )
             )
           )
       ),
       slots AS (
         SELECT candidate.*,
                slot.start_at,
                slot.start_at+candidate.duration_minutes*interval '1 minute' AS end_at
         FROM candidates candidate
         CROSS JOIN LATERAL generate_series(
           candidate.opens_at,
           candidate.closes_at-candidate.duration_minutes*interval '1 minute',
           $9::integer*interval '1 minute'
         ) AS slot(start_at)
       )
       SELECT slots.barber_id,slots.barber_name,slots.start_at,slots.end_at,slots.duration_minutes
       FROM slots
       WHERE slots.start_at>=now() AND (slots.start_at AT TIME ZONE $7)::date=$3::date
         AND NOT EXISTS (
           SELECT 1 FROM reserved_appointments appointment
           WHERE appointment.id IS DISTINCT FROM $8::uuid
             AND appointment.barber_id=slots.barber_id
             AND appointment.status NOT IN ('cancelled','no_show','completed')
             AND appointment.starts_at<slots.end_at
             AND COALESCE(appointment.ends_at,appointment.starts_at+interval '30 minutes')>slots.start_at
         )
         AND NOT EXISTS (
           SELECT 1 FROM visits visit
           WHERE visit.assigned_barber_id=slots.barber_id
             AND visit.status IN ('assigned','serving','paused')
             AND COALESCE(visit.started_at,visit.appointment_at,visit.created_at)<slots.end_at
             AND COALESCE(visit.started_at,visit.appointment_at,visit.created_at)
                 +(COALESCE((SELECT SUM(COALESCE((link.booked_service->>'durationMinutes')::int,service.duration_minutes))
                             FROM visit_services link
                             JOIN services service ON service.id=link.service_id
                             WHERE link.visit_id=visit.id),30)
                   +visit.duration_extension_minutes)*interval '1 minute'>slots.start_at
         )
         AND NOT EXISTS (
           SELECT 1 FROM barber_breaks period
           WHERE period.barber_id=slots.barber_id
             AND period.starts_at<slots.end_at AND period.ends_at>slots.start_at
         )
         AND NOT EXISTS (
           SELECT 1 FROM barber_leaves period
           WHERE period.barber_id=slots.barber_id
             AND period.starts_at<slots.end_at AND period.ends_at>slots.start_at
         )
       ORDER BY slots.start_at,slots.barber_name`,
      [salonId, effectiveBranchId, date, serviceIds, durationMinutes, barberId, context.rows[0].timezone, excludeAppointmentId, APPOINTMENT_SLOT_INTERVAL_MINUTES],
    );
    const room=await pgCapacity(executor,salonId,effectiveBranchId,excludeAppointmentId);
    return {
      salonId,
      branchId: effectiveBranchId,
      date,
      durationMinutes,
      slots: result.rows.filter(row=>room(+new Date(row.start_at),+new Date(row.end_at))).map((slot) => ({
        barberId: slot.barber_id,
        barberName: slot.barber_name,
        startAt: new Date(slot.start_at).toISOString(),
        endAt: new Date(slot.end_at).toISOString(),
        durationMinutes: Number(slot.duration_minutes),
      })),
    };
  }

  return {
    pool,
    transaction,
    users: {
      findById: (id) => pool.query("SELECT * FROM users WHERE id=$1", [id]),
      findByPhone: (phone) => pool.query("SELECT * FROM users WHERE phone=$1", [phone]),
      createCustomer: (phone) => pool.query(
        "INSERT INTO users(id,phone,role,status) VALUES(gen_random_uuid(),$1,'customer','active') ON CONFLICT(phone) DO UPDATE SET phone=EXCLUDED.phone RETURNING *",
        [phone]),
    },
    salons: {
      list: (limit = 100) => pool.query("SELECT * FROM salons ORDER BY created_at DESC LIMIT $1", [limit]),
      find: (id) => pool.query("SELECT * FROM salons WHERE id=$1", [id]),
      create: (record) => pool.query(
        `INSERT INTO salons(id,name,address,timezone,status,created_at)
         VALUES (COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,COALESCE($6,now()))
         ON CONFLICT(id) DO NOTHING RETURNING *`,
        [record.id || "",record.name,record.address || null,record.timezone || "Asia/Kolkata",record.status || "active",record.createdAt || null]),
    },
    savedSalons: {
      listByUser: (userId) => pool.query(
        `SELECT s.*, saved.created_at AS saved_at
         FROM saved_salons saved
         JOIN salons s ON s.id=saved.salon_id
         WHERE saved.user_id=$1
         ORDER BY saved.created_at DESC`,
        [userId],
      ),
      saveForUser: (userId, salonId) => transaction(async (client) => {
        const salon = await client.query("SELECT id FROM salons WHERE id=$1 FOR KEY SHARE", [salonId]);
        if (!salon.rowCount) {
          const error = new Error("Salon not found");
          error.status = 404;
          throw error;
        }
        await client.query(
          "INSERT INTO saved_salons(user_id,salon_id) VALUES($1,$2) ON CONFLICT(user_id,salon_id) DO NOTHING",
          [userId, salonId],
        );
      }),
      removeForUser: (userId, salonId) => pool.query(
        "DELETE FROM saved_salons WHERE user_id=$1 AND salon_id=$2",
        [userId, salonId],
      ),
    },
    discovery: {
      list: async ({ coordinates = null, radiusKm = null, includeDemo = false } = {}) => {
        const parameters = [includeDemo];
        let radiusPredicate = "";
        let radiusOrder = "";
        let distance = "NULL::double precision";
        if (coordinates) {
          parameters.push(coordinates.latitude, coordinates.longitude);
          if (postgisInstalled === undefined) {
            const extension = await pool.query("SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='postgis') AS installed");
            postgisInstalled = extension.rows[0]?.installed === true;
          }
          const latitude = "COALESCE(b.latitude,s.latitude)::double precision";
          const longitude = "COALESCE(b.longitude,s.longitude)::double precision";
          const haversineDistance = `2*6371.0088*ASIN(SQRT(LEAST(1::double precision,
            SIN(RADIANS(${latitude}-$2::double precision)/2)^2
            + COS(RADIANS($2::double precision))*COS(RADIANS(${latitude}))
              * SIN(RADIANS(${longitude}-$3::double precision)/2)^2
          )))`;
          const originPoint = "ST_SetSRID(ST_MakePoint($3::double precision,$2::double precision),4326)::geography";
          const salonPoint = `COALESCE(b.location_geography,s.location_geography)`;
          distance = postgisInstalled
            ? `ST_Distance(${salonPoint},${originPoint})/1000.0`
            : haversineDistance;
          if (radiusKm !== null) {
            parameters.push(radiusKm);
            const withinRadius = postgisInstalled
              ? `(
                  (b.location_geography IS NOT NULL
                    AND ST_DWithin(b.location_geography,${originPoint},$4::double precision*1000))
                  OR ((b.id IS NULL OR b.location_geography IS NULL)
                    AND s.location_geography IS NOT NULL
                    AND ST_DWithin(s.location_geography,${originPoint},$4::double precision*1000))
                )`
              : `${haversineDistance} <= $4::double precision`;
            radiusPredicate = `AND ${latitude} IS NOT NULL AND ${longitude} IS NOT NULL
              AND ${withinRadius}`;
          }
          radiusOrder = `${distance},`;
        }
        return pool.query(
        `SELECT s.id::text AS "salonId",
                b.id::text AS "branchId",
                s.name,
                s.description,
                COALESCE(b.name,s.name) AS "branchName",
                COALESCE(b.address,s.address) AS address,
                COALESCE(b.locality,s.locality) AS locality,
                COALESCE(b.city,s.city) AS city,
                COALESCE(b.pin_code,s.pin_code) AS "pinCode",
                COALESCE(b.timezone,s.timezone) AS timezone,
                COALESCE(b.latitude,s.latitude) AS latitude,
                COALESCE(b.longitude,s.longitude) AS longitude,
                ${distance} AS "distanceKm",
                COALESCE(b.image_url,s.image_url) AS "imageUrl",
                ARRAY(SELECT p.id FROM salon_photos p WHERE p.salon_id=s.id AND (p.branch_id=b.id OR p.branch_id IS NULL) ORDER BY p.branch_id NULLS LAST,p.position,p.id) AS "photoIds",
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'id',service.id::text,
                    'name',service.name,
                    'price',service.price_inr,
                    'duration',service.duration_minutes,
                    'categoryName',category.name
                  ) ORDER BY service.name)
                  FROM services service
                  LEFT JOIN service_categories category ON category.id=service.category_id
                  WHERE service.salon_id=s.id AND service.active=true
                    AND (service.branch_id IS NULL OR service.branch_id=b.id)
                ),'[]'::jsonb) AS services,
                (
                  SELECT MIN(service.price_inr)
                  FROM services service
                  WHERE service.salon_id=s.id AND service.active=true
                    AND (service.branch_id IS NULL OR service.branch_id=b.id)
                ) AS "minimumPrice",
                (
                  SELECT MAX(service.price_inr)
                  FROM services service
                  WHERE service.salon_id=s.id AND service.active=true
                    AND (service.branch_id IS NULL OR service.branch_id=b.id)
                ) AS "maximumPrice",
                (
                  SELECT ROUND(AVG(review.rating)::numeric,1)
                  FROM reviews review
                  LEFT JOIN visits reviewed_visit ON reviewed_visit.id=review.visit_id
                  WHERE review.salon_id=s.id AND review.verified=true
                    AND (b.id IS NULL OR reviewed_visit.branch_id=b.id)
                ) AS rating,
                (
                  SELECT COUNT(*)::integer
                  FROM reviews review
                  LEFT JOIN visits reviewed_visit ON reviewed_visit.id=review.visit_id
                  WHERE review.salon_id=s.id AND review.verified=true
                    AND (b.id IS NULL OR reviewed_visit.branch_id=b.id)
                ) AS "verifiedReviewCount",
                (
                  SELECT CASE WHEN COUNT(*)=0 THEN NULL::boolean
                    ELSE BOOL_OR(CASE WHEN hours.weekday=local_clock.current_weekday
                      THEN hours.opens_at<=local_clock.current_time AND (hours.closes_at>local_clock.current_time OR hours.closes_at<hours.opens_at)
                      ELSE hours.closes_at>local_clock.current_time END)
                    END
                  FROM salon_working_hours hours
                  CROSS JOIN LATERAL (
                    SELECT (now() AT TIME ZONE COALESCE(b.timezone,s.timezone))::time AS current_time,
                           EXTRACT(DOW FROM now() AT TIME ZONE COALESCE(b.timezone,s.timezone))::integer AS current_weekday
                  ) local_clock
                  WHERE hours.salon_id=s.id
                    AND (hours.weekday=local_clock.current_weekday OR (hours.opens_at>hours.closes_at AND (hours.weekday+1)%7=local_clock.current_weekday))
                    AND (
                      hours.branch_id=b.id
                      OR (hours.branch_id IS NULL AND NOT EXISTS (
                        SELECT 1 FROM salon_working_hours branch_hours
                        WHERE branch_hours.salon_id=s.id AND branch_hours.branch_id=b.id
                      ))
                    )
                ) AS "isOpen",
                (
                  SELECT COUNT(*)::integer
                  FROM barbers barber
                  WHERE barber.salon_id=s.id AND barber.active=true
                    AND (b.id IS NULL OR barber.branch_id IS NULL OR barber.branch_id=b.id)
                    AND EXISTS (
                      SELECT 1 FROM barber_schedules schedule
                      CROSS JOIN LATERAL (SELECT now() AT TIME ZONE COALESCE(b.timezone,s.timezone) t) clock
                      CROSS JOIN LATERAL (VALUES(t::date),(t::date-1)) dates(d)
                      WHERE schedule.barber_id=barber.id AND schedule.weekday=extract(dow from d)
                        AND d+schedule.starts_at<=t AND d+schedule.ends_at+(schedule.ends_at<schedule.starts_at)::int*interval '1 day'>t
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM barber_breaks break_period
                      WHERE break_period.barber_id=barber.id AND break_period.starts_at<=now() AND break_period.ends_at>now()
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM barber_leaves leave_period
                      WHERE leave_period.barber_id=barber.id AND leave_period.starts_at<=now() AND leave_period.ends_at>now()
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM visits active_visit
                      WHERE active_visit.assigned_barber_id=barber.id
                        AND active_visit.status IN ('assigned','serving','paused')
                    )
                ) AS "availableBarberCount",
                (
                  SELECT CASE WHEN COUNT(*)=0 THEN 0
                    ELSE CEIL(
                      SUM(GREATEST(
                        0,
                        COALESCE(service_time.minutes,30)+visit.duration_extension_minutes
                        - CASE WHEN visit.status IN ('serving','paused') AND visit.started_at IS NOT NULL
                          THEN GREATEST(0,EXTRACT(EPOCH FROM (now()-visit.started_at))/60)
                          ELSE 0 END
                      )) / GREATEST((
                        SELECT COUNT(*) FROM barbers active_barber
                        WHERE active_barber.salon_id=s.id AND active_barber.active=true
                          AND (b.id IS NULL OR active_barber.branch_id IS NULL OR active_barber.branch_id=b.id)
                      ),1)::numeric
                    )::integer
                    END
                  FROM queue_entries queue
                  JOIN visits visit ON visit.id=queue.visit_id
                  LEFT JOIN LATERAL (
                    SELECT SUM(COALESCE((visit_service.booked_service->>'durationMinutes')::int,service.duration_minutes))::integer AS minutes
                    FROM visit_services visit_service
                    JOIN services service ON service.id=visit_service.service_id
                    WHERE visit_service.visit_id=visit.id
                  ) service_time ON true
                  WHERE visit.salon_id=s.id AND (b.id IS NULL OR visit.branch_id=b.id)
                    AND visit.status IN ('checked_in','waiting','assigned','serving','paused')
                ) AS "waitMinutes",
                (
                  SELECT MAX(visit.updated_at)
                  FROM visits visit
                  WHERE visit.salon_id=s.id AND (b.id IS NULL OR visit.branch_id=b.id)
                ) AS "waitEstimateUpdatedAt"
         FROM salons s
         LEFT JOIN salon_branches b ON b.salon_id=s.id
         WHERE s.status='active'
           AND ($1::boolean OR to_jsonb(s)->>'demo_test_id' IS NULL)
           ${radiusPredicate}
         ORDER BY ${radiusOrder}s.name,COALESCE(b.name,s.name)`,
        parameters,
        );
      },
    },
    services: {
      listBySalon: (salonId) => pool.query("SELECT * FROM services WHERE salon_id=$1 ORDER BY name", [salonId]),
      create: (record) => transaction(async client=>{
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["service-create:"+record.salonId]);
        return client.query(
        `INSERT INTO services(id,salon_id,branch_id,category_id,name,duration_minutes,price_inr,active,description)
        SELECT COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9
        WHERE ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM salon_branches WHERE id=$3 AND salon_id=$2))
          AND NOT EXISTS (SELECT 1 FROM services WHERE salon_id=$2 AND ($3 IS NULL OR branch_id IS NULL OR branch_id=$3)
            AND lower(trim(regexp_replace(name,'[[:space:]]+',' ','g')))=lower(trim(regexp_replace($5,'[[:space:]]+',' ','g'))))
        ON CONFLICT(id) DO NOTHING RETURNING *`,
        [record.id || "",record.salonId,record.branchId||null,record.categoryId||null,record.name,Number(record.duration || record.durationMinutes || 30),Number(record.price || record.priceInr || 0),record.active !== false,record.description||null]);
      }),
      update: (serviceId,updates,actorId) => transaction(async (client) => {
        const service=await client.query("SELECT salon_id FROM services WHERE id=$1 FOR UPDATE",[serviceId]);
        if (!service.rowCount) { const error=new Error("Service not found"); error.status=404; throw error; }
        const salonId=service.rows[0].salon_id;
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`salon:${salonId}:queue`]);
        if(updates.name){
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["service-create:"+salonId]);
          const duplicate=await client.query(`SELECT 1 FROM services s JOIN services current_service ON current_service.id=$1
            WHERE s.salon_id=$2 AND s.id<>$1 AND (s.branch_id IS NULL OR current_service.branch_id IS NULL OR s.branch_id=current_service.branch_id)
            AND lower(trim(regexp_replace(s.name,'[[:space:]]+',' ','g')))=lower(trim(regexp_replace($3,'[[:space:]]+',' ','g')))`,[serviceId,salonId,updates.name]);
          if(duplicate.rowCount)throw Object.assign(Error("Service already exists"),{status:409});
        }
        const result=await client.query(
          `UPDATE services SET
             name=COALESCE($2,name),
             duration_minutes=COALESCE($3,duration_minutes),
             price_inr=COALESCE($4,price_inr),
             active=COALESCE($5,active),
             description=COALESCE($8,description),
             category_id=CASE WHEN $6 THEN $7::uuid ELSE category_id END,
             updated_at=now()
           WHERE id=$1 RETURNING *`,
          [serviceId,updates.name??null,updates.durationMinutes??null,updates.priceInr??null,updates.active??null,
            Object.hasOwn(updates,"categoryId"),updates.categoryId??null,updates.description??null],
        );
        await client.query(
          "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'service_updated','service',$3,$4)",
          [salonId,actorId,serviceId,{changedFields:Object.keys(updates)}],
        );
        return result;
      }),
    },
    barbers: {
      listBySalon: (salonId) => pool.query("SELECT * FROM barbers WHERE salon_id=$1 ORDER BY name", [salonId]),
      skills: (barberId) => pool.query("SELECT s.* FROM services s JOIN barber_services bs ON bs.service_id=s.id WHERE bs.barber_id=$1", [barberId]),
      create: (record) => transaction(async client=>{
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["team:"+record.salonId]);
        const existing=await client.query("SELECT id FROM barbers WHERE salon_id=$1 AND branch_id IS NOT DISTINCT FROM $2 AND lower(trim(name))=lower(trim($3::text))",[record.salonId,record.branchId||null,record.name]);
        if(existing.rowCount || (record.contactPhone&&(await client.query("SELECT 1 FROM barbers WHERE salon_id=$1 AND contact_phone=$2",[record.salonId,record.contactPhone])).rowCount)) return {rowCount:0,rows:[]};
        const saved=await client.query(
        `INSERT INTO barbers(id,salon_id,branch_id,user_id,name,active)
         SELECT COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,true
         WHERE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM salon_branches WHERE id=$3 AND salon_id=$2)
         ON CONFLICT(id) DO NOTHING RETURNING *`,
        [record.id || "",record.salonId,record.branchId||null,record.userId||null,record.name]);
        if(saved.rowCount && record.serviceIds?.length){
          const skills=await client.query("INSERT INTO barber_services(barber_id,service_id) SELECT $1,id FROM services WHERE id=ANY($2::uuid[]) AND salon_id=$3 AND active AND (branch_id IS NULL OR branch_id=$4)",[saved.rows[0].id,record.serviceIds,record.salonId,record.branchId||null]);
          if(skills.rowCount!==record.serviceIds.length) throw Object.assign(new Error("Invalid service for barber"),{status:400});
        }
        if(saved.rowCount){
          const barber=saved.rows[0].id;
          await client.query("UPDATE barbers SET contact_phone=$2 WHERE id=$1",[barber,record.contactPhone]);
          if(record.avatar)await postgresImages(pool).uploadImage(client,{barber,image:record.avatar,actor:record.actor});
          if(record.useBusinessHours)await client.query("INSERT INTO barber_schedules(barber_id,weekday,starts_at,ends_at) SELECT $1,weekday,opens_at,closes_at FROM salon_working_hours WHERE salon_id=$2 AND branch_id=$3",[barber,record.salonId,record.branchId]);
          else for(const h of record.schedules||[])await client.query("INSERT INTO barber_schedules(barber_id,weekday,starts_at,ends_at) VALUES($1,$2,$3,$4)",[barber,h.weekday,h.startsAt,h.endsAt]);
        }
        return saved;
      }),
      deactivate: (barberId, actorId) => transaction(async client => {
        const found = await client.query("SELECT salon_id FROM barbers WHERE id=$1", [barberId]);
        if (!found.rowCount) throw Object.assign(new Error("Barber not found"), { status: 404 });
        const salonId = found.rows[0].salon_id;
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`salon:${salonId}:queue`]);
        const locked = await client.query(
          "SELECT id,salon_id,user_id,active FROM barbers WHERE id=$1 FOR UPDATE",
          [barberId],
        );
        if (!locked.rowCount) throw Object.assign(new Error("Barber not found"), { status: 404 });
        const barber = locked.rows[0];
        if (!barber.active) throw Object.assign(new Error("Barber is already removed from the team"), { status: 409 });
        const appointment = await client.query(
          `SELECT id FROM appointments WHERE barber_id=$1 AND starts_at>now()
           AND status NOT IN ('completed','cancelled','no_show') LIMIT 1`,
          [barberId],
        );
        if (appointment.rowCount) {
          throw Object.assign(new Error("Reassign or cancel this barber's future appointments before removing them"), { status: 409 });
        }
        const visit = await client.query(
          "SELECT id FROM visits WHERE assigned_barber_id=$1 AND status=ANY($2::text[]) LIMIT 1",
          [barberId, ACTIVE_VISIT_STATUSES],
        );
        if (visit.rowCount) {
          throw Object.assign(new Error("Complete or reassign this barber's active visits before removing them"), { status: 409 });
        }
        const updated = await client.query(
          "UPDATE barbers SET active=false,updated_at=now() WHERE id=$1 RETURNING *",
          [barberId],
        );
        if (barber.user_id) {
          await client.query(
            "DELETE FROM salon_members WHERE salon_id=$1 AND user_id=$2 AND role='barber'",
            [salonId, barber.user_id],
          );
        }
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'barber_removed','barber',$3,'{"historyPreserved":true}')`,
          [salonId, actorId, barberId],
        );
        return updated.rows[0];
      }),
    },
    schedules: {
      listBarber: (barberId) => pool.query("SELECT * FROM barber_schedules WHERE barber_id=$1 ORDER BY weekday,starts_at", [barberId]),
      breaks: (barberId) => pool.query("SELECT * FROM barber_breaks WHERE barber_id=$1", [barberId]),
      leaves: (barberId) => pool.query("SELECT * FROM barber_leaves WHERE barber_id=$1", [barberId]),
      replaceWeekly: (barberId,periods,actorId=null) => transaction(async (client) => {
        const barber=await client.query("SELECT salon_id,branch_id FROM barbers WHERE id=$1 FOR UPDATE",[barberId]);
        if (!barber.rowCount) { const error=new Error("Barber not found"); error.status=404; throw error; }
        const {salon_id:salonId,branch_id:branchId}=barber.rows[0];
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`salon:${salonId}:queue`]);
        const conflicts=await client.query(
          `WITH requested AS (
             SELECT (entry->>'weekday')::integer AS weekday,
                    (entry->>'startsAt')::time AS starts_at,
                    (entry->>'endsAt')::time AS ends_at
             FROM jsonb_array_elements($2::jsonb) entry
           )
           SELECT appointment.id
           FROM reserved_appointments appointment
           JOIN salons salon ON salon.id=appointment.salon_id
           LEFT JOIN salon_branches branch ON branch.id=$3
           WHERE appointment.barber_id=$1
             AND appointment.status NOT IN ('cancelled','no_show','completed')
             AND appointment.starts_at>=now()
             AND NOT EXISTS(
               SELECT 1 FROM requested period
               CROSS JOIN LATERAL (SELECT coalesce(branch.timezone,salon.timezone) tz) zone
               CROSS JOIN LATERAL (VALUES((appointment.starts_at AT TIME ZONE tz)::date),((appointment.starts_at AT TIME ZONE tz)::date-1)) dates(d)
               WHERE period.weekday=extract(dow FROM d)
                 AND (d+period.starts_at) AT TIME ZONE tz<=appointment.starts_at
                 AND (d+period.ends_at+(period.ends_at<period.starts_at)::int*interval '1 day') AT TIME ZONE tz>=coalesce(appointment.ends_at,appointment.starts_at+interval '30 minutes')
             )
           LIMIT 1`,
          [barberId,JSON.stringify(periods),branchId],
        );
        if (conflicts.rowCount) { const error=new Error("Schedule change conflicts with a future appointment"); error.status=409; throw error; }
        await client.query("DELETE FROM barber_schedules WHERE barber_id=$1",[barberId]);
        for (const period of periods) {
          await client.query(
            "INSERT INTO barber_schedules(barber_id,weekday,starts_at,ends_at) VALUES($1,$2,$3,$4)",
            [barberId,period.weekday,period.startsAt,period.endsAt],
          );
        }
        await client.query(
          "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'barber_schedule_updated','barber',$3,$4)",
          [salonId,actorId,barberId,{periodCount:periods.length}],
        );
        return (await client.query("SELECT * FROM barber_schedules WHERE barber_id=$1 ORDER BY weekday,starts_at",[barberId]));
      }),
      resumeBreak: (barberId,actorId) => transaction(async client=>{
        const result=await client.query("UPDATE barber_leaves SET ends_at=now() WHERE barber_id=$1 AND reason='Break' AND starts_at<now() AND ends_at>now() RETURNING id",[barberId]);
        if(!result.rowCount) throw Object.assign(new Error("No active break"),{status:409});
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) SELECT gen_random_uuid(),salon_id,$2,'barber_resumed','barber',id::text,'{}' FROM barbers WHERE id=$1",[barberId,actorId]);
        return {resumed:true};
      }),
      addLeave: (barberId,period,actorId=null) => transaction(async (client) => {
        const barber=await client.query("SELECT salon_id FROM barbers WHERE id=$1 FOR UPDATE",[barberId]);
        if (!barber.rowCount) { const error=new Error("Barber not found"); error.status=404; throw error; }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`salon:${barber.rows[0].salon_id}:queue`]);
        const conflict=await client.query(`SELECT 1 FROM barber_leaves WHERE barber_id=$1 AND starts_at<$3 AND ends_at>$2
          UNION ALL SELECT 1 FROM barber_breaks WHERE barber_id=$1 AND starts_at<$3 AND ends_at>$2
          UNION ALL SELECT 1 FROM reserved_appointments WHERE barber_id=$1 AND starts_at<$3 AND ends_at>$2 AND status NOT IN ('cancelled','completed','no_show') LIMIT 1`,[barberId,period.start,period.end]);
        if(conflict.rowCount) throw Object.assign(new Error("Conflicts with an appointment or time away"),{status:409});
        const result=await client.query("INSERT INTO barber_leaves(barber_id,starts_at,ends_at,reason) VALUES($1,$2,$3,$4) RETURNING *",
          [barberId,period.start,period.end,period.reason||null]);
        await client.query(
          "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'barber_unavailability_added','barber',$3,$4)",
          [barber.rows[0].salon_id,actorId,barberId,{start:period.start,end:period.end,reason:period.reason||null}],
        );
        return result;
      }),
    },
    salonPolicies: {
      get: (salonId) => pool.query("SELECT policy FROM salon_policies WHERE salon_id=$1",[salonId]),
      set: (salonId,policy) => pool.query("INSERT INTO salon_policies(salon_id,policy) VALUES($1,$2) ON CONFLICT(salon_id) DO UPDATE SET policy=EXCLUDED.policy,updated_at=now() RETURNING policy",
        [salonId,policy]),
    },
    branches: {
      chairs:(salon,branch,actor,config)=>transaction(async db=>{
        await requireBranchOwner(db,salon,actor,branch);
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",["salon:"+salon+":queue"]);
        const room=await pgCapacity(db,salon,branch,null,null,config);
        if(!room(Date.now(),Infinity,0))throw Object.assign(Error("Existing reservations need more chairs"),{status:409});
        return db.query("UPDATE salon_branches SET chair_count=$3,unavailable_chairs=$4 WHERE salon_id=$1 AND id=$2 RETURNING *",[salon,branch,config.chairCount,config.unavailableChairs]);
      }),
      listBySalon: (salonId, branchId = null) => pool.query(
        `SELECT * FROM salon_branches
         WHERE salon_id=$1 AND ($2::uuid IS NULL OR id=$2)
         ORDER BY name`,
        [salonId, branchId],
      ),
      create: (salonId, branch, actorId) => transaction(async (client) => {
        await requireBranchOwner(client, salonId, actorId, null, { create: true });
        const salon = await client.query("SELECT id FROM salons WHERE id=$1 FOR UPDATE", [salonId]);
        if (!salon.rowCount) {
          const error = new Error("Salon not found");
          error.status = 404;
          throw error;
        }
        if((await client.query("SELECT 1 FROM salon_branches WHERE salon_id=$1 AND lower(trim(name))=lower($2)",[salonId,branch.name])).rowCount)throw Object.assign(Error("Duplicate branch name"),{status:409});
        for(const source of [branch.copyServicesFrom,branch.copyHoursFrom])if(source&&!(await client.query("SELECT 1 FROM salon_branches WHERE id=$1 AND salon_id=$2",[source,salonId])).rowCount)throw Object.assign(Error("Invalid source branch"),{status:403});
        const created = await client.query(
          `INSERT INTO salon_branches(
             id,salon_id,name,address,timezone,latitude,longitude,locality,city,pin_code,chair_count
           ) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [salonId, branch.name, branch.address || null, branch.timezone,
            branch.latitude ?? null, branch.longitude ?? null, branch.locality || null,
            branch.city || null, branch.pinCode || null,branch.chairCount],
        );
        const dest=created.rows[0].id;
        if(branch.copyServicesFrom)await client.query("INSERT INTO services(id,salon_id,branch_id,category_id,name,duration_minutes,price_inr,active,description) SELECT gen_random_uuid(),salon_id,$1,category_id,name,duration_minutes,price_inr,true,description FROM services WHERE branch_id=$2 AND salon_id=$3 AND active",[dest,branch.copyServicesFrom,salonId]);
        if(branch.copyHoursFrom)await client.query("INSERT INTO salon_working_hours(id,salon_id,branch_id,weekday,opens_at,closes_at) SELECT gen_random_uuid(),salon_id,$1,weekday,opens_at,closes_at FROM salon_working_hours WHERE branch_id=$2 AND salon_id=$3",[dest,branch.copyHoursFrom,salonId]);
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'salon_branch_created','branch',$3,$4)`,
          [salonId, actorId, created.rows[0].id, { name: branch.name }],
        );
        return created;
      }),
      update: (salonId, branchId, updates, actorId) => transaction(async (client) => {
        await requireBranchOwner(client, salonId, actorId, branchId);
        const updated = await client.query(
          `UPDATE salon_branches
           SET name=COALESCE($1,name),address=CASE WHEN $2 THEN $3 ELSE address END,
               latitude=CASE WHEN $4 THEN $5 ELSE latitude END,
               longitude=CASE WHEN $4 THEN $6 ELSE longitude END,
               locality=CASE WHEN $7 THEN $8 ELSE locality END,
               city=CASE WHEN $9 THEN $10 ELSE city END,
               pin_code=CASE WHEN $11 THEN $12 ELSE pin_code END,
               updated_at=now()
           WHERE id=$13 AND salon_id=$14
           RETURNING *`,
          [updates.name || null, Object.hasOwn(updates, "address"), updates.address,
            Object.hasOwn(updates, "latitude"), updates.latitude, updates.longitude,
            Object.hasOwn(updates, "locality"), updates.locality,
            Object.hasOwn(updates, "city"), updates.city,
            Object.hasOwn(updates, "pinCode"), updates.pinCode, branchId, salonId],
        );
        if (!updated.rowCount) {
          const error = new Error("Branch not found");
          error.status = 404;
          throw error;
        }
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'salon_branch_updated','branch',$3,$4)`,
          [salonId, actorId, branchId, { changedFields: Object.keys(updates) }],
        );
        return updated;
      }),
      listHours: (salonId, branchId) => pool.query(
        `SELECT weekday,opens_at,closes_at FROM salon_working_hours
         WHERE salon_id=$1 AND branch_id=$2 ORDER BY weekday,opens_at`,
        [salonId, branchId],
      ),
      replaceHours: (salonId, branchId, periods, actorId) => transaction(async (client) => {
        await requireBranchOwner(client, salonId, actorId, branchId);
        const branch = await client.query(
          "SELECT id FROM salon_branches WHERE id=$1 AND salon_id=$2 FOR UPDATE",
          [branchId, salonId],
        );
        if (!branch.rowCount) {
          const error = new Error("Branch not found");
          error.status = 404;
          throw error;
        }
        await client.query(
          "DELETE FROM salon_working_hours WHERE salon_id=$1 AND branch_id=$2",
          [salonId, branchId],
        );
        for (const period of periods) {
          await client.query(
            `INSERT INTO salon_working_hours(id,salon_id,branch_id,weekday,opens_at,closes_at)
             VALUES(gen_random_uuid(),$1,$2,$3,$4::time,$5::time)`,
            [salonId, branchId, period.weekday, period.opensAt, period.closesAt],
          );
        }
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'salon_branch_hours_updated','branch',$3,$4)`,
          [salonId, actorId, branchId, { intervalCount: periods.length }],
        );
        return periods;
      }),
    },
    appointments: {
      listBySalon: (salonId) => pool.query("SELECT * FROM appointments WHERE salon_id=$1 ORDER BY starts_at", [salonId]),
      find: (id) => pool.query("SELECT * FROM appointments WHERE id=$1", [id]),
      availableSlots: (options) => availableAppointmentSlots(pool, options),
      create: (record) => transaction(async (client) => {
        const salon = await client.query("SELECT id FROM salons WHERE id=$1", [record.salonId]);
        if (!salon.rowCount) { const error = new Error("Salon not found"); error.status=404; throw error; }
        if (record.customerId && !(await client.query("SELECT 1 FROM users WHERE id=$1",[record.customerId])).rowCount) { const error=new Error("Customer not found"); error.status=400; throw error; }
        const start = record.startAt || record.startsAt;
        if (!start || Number.isNaN(new Date(start).getTime())) { const error=new Error("Valid start time is required"); error.status=400; throw error; }
        const serviceIds=record.serviceIds || (record.serviceId ? [record.serviceId] : []);
        if (!serviceIds.length || serviceIds.some((serviceId)=>typeof serviceId!=="string") || new Set(serviceIds).size !== serviceIds.length) {
          const error=new Error("One or more unique service ids are required"); error.status=400; throw error;
        }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`salon:${record.salonId}:queue`]);
        const services = await client.query(
          "SELECT id,duration_minutes,branch_id,price_inr FROM services WHERE salon_id=$1 AND active=true AND id=ANY($2::uuid[])",
          [record.salonId, serviceIds],
        );
        if (services.rowCount !== serviceIds.length) { const error=new Error("Invalid service for salon"); error.status=400; throw error; }
        const branchId = record.branchId || services.rows[0].branch_id;
        const branches = new Set(services.rows.map(service => service.branch_id));
        if (branches.size > 1) { const error=new Error("Services span multiple branches"); error.status=400; throw error; }
        if (services.rows[0].branch_id && branchId !== services.rows[0].branch_id) { const error=new Error("Service is not available at this branch"); error.status=400; throw error; }
        let offerPriceInr = null;
        let offerSnapshot = null;
        if (record.paymentPending) {
          const attemptResult = await client.query(
            `SELECT offer_id,offer_snapshot,service_total_paise
             FROM payment_attempts
             WHERE id=$1 AND customer_id=$2 AND salon_id=$3 AND status='creating'
             FOR UPDATE`,
            [record.paymentAttemptId, record.customerId, record.salonId],
          );
          const attempt = attemptResult.rows[0];
          if (!attempt || (attempt.offer_id || null) !== (record.offerId || null)) {
            const error = new Error("The payment reservation could not be verified");
            error.status = 409;
            throw error;
          }
          if (attempt.offer_snapshot) {
            offerSnapshot = attempt.offer_snapshot;
            offerPriceInr = Number(offerSnapshot.offerPriceInr);
            const bookedServiceIds = [...(offerSnapshot.serviceIds || [])].sort();
            if (bookedServiceIds.length !== serviceIds.length
              || bookedServiceIds.some((serviceId, index) => serviceId !== [...serviceIds].sort()[index])
              || BigInt(attempt.service_total_paise) !== BigInt(Math.round(offerPriceInr * 100))) {
              const error = new Error("The payment reservation does not match the selected combo");
              error.status = 409;
              throw error;
            }
          }
        } else if (record.offerId) {
          const offerResult = await client.query(
            `SELECT id,name,category,service_ids,offer_price_inr
             FROM offers WHERE id=$1 AND salon_id=$2
               AND (branch_id IS NULL OR branch_id IS NOT DISTINCT FROM $3::uuid)
               AND active=true AND (valid_from IS NULL OR valid_from<=CURRENT_DATE)
               AND (valid_until IS NULL OR valid_until>=CURRENT_DATE)`,
            [record.offerId, record.salonId, branchId],
          );
          const offer = offerResult.rows[0];
          if (!offer || offer.service_ids.length !== serviceIds.length
            || offer.service_ids.some((serviceId) => !serviceIds.includes(serviceId))) {
            const error = new Error("This combo offer is unavailable for the selected services or branch");
            error.status = 409;
            throw error;
          }
          const regularPriceInr = services.rows.reduce((sum, service) => sum + Number(service.price_inr), 0);
          offerPriceInr = Number(offer.offer_price_inr);
          if (!Number.isFinite(regularPriceInr) || offerPriceInr <= 0 || offerPriceInr >= regularPriceInr) {
            const error = new Error("This combo offer no longer has a discount; contact the salon");
            error.status = 409;
            throw error;
          }
          offerSnapshot = {
            id: offer.id,
            name: offer.name,
            category: offer.category,
            serviceIds: [...offer.service_ids],
            regularPriceInr: Number(regularPriceInr.toFixed(2)),
            offerPriceInr,
          };
        }
        const duplicate=await client.query(
          `SELECT id FROM visits WHERE salon_id=$1
           AND (($2::uuid IS NOT NULL AND customer_id=$2)
             OR ($2::uuid IS NULL AND customer_name=$3))
           AND (metadata->'lifecycle' ?| ARRAY['reviewedAt','needsReview']) IS NOT TRUE AND status NOT IN ('completed','cancelled','no_show') LIMIT 1`,
          [record.salonId,record.customerId||null,record.customer||record.customerName||null],
        );
        if (duplicate.rowCount) { const error=new Error("Customer already has an active visit"); error.status=409; throw error; }
        if (record.customerId) {
          const pendingPayment = await client.query(
            `SELECT id FROM payment_attempts
             WHERE customer_id=$1 AND status IN ('creating','created','authorized')
               AND expires_at>now() AND id IS DISTINCT FROM $2::uuid
               AND ($2::uuid IS NOT NULL OR (salon_id=$3 AND purpose='booking')) LIMIT 1 FOR UPDATE`,
            [record.customerId, record.paymentPending ? record.paymentAttemptId : null, record.salonId],
          );
          if (pendingPayment.rowCount) {
            const error = new Error("A booking payment is already pending");
            error.status = 409;
            throw error;
          }
        }
        const bookingDate=await client.query(
          `SELECT to_char(($3::timestamptz AT TIME ZONE COALESCE(branch.timezone,salon.timezone))::date,'YYYY-MM-DD') AS date
           FROM salons salon
           LEFT JOIN salon_branches branch ON branch.id=$2 AND branch.salon_id=salon.id
           WHERE salon.id=$1`,
          [record.salonId,branchId,start],
        );
        if (!bookingDate.rowCount) { const error=new Error("Salon not found"); error.status=404; throw error; }
        const availability=await availableAppointmentSlots(client,{
          salonId:record.salonId,branchId,serviceIds,barberId:record.barberId||null,date:bookingDate.rows[0].date,
        }, services);
        const requestedStart=new Date(start).getTime();
        const chosenSlot=availability.slots.find((slot)=>new Date(slot.startAt).getTime()===requestedStart);
        if (!chosenSlot) {
          const error=new Error("Appointment slot is unavailable or outside the barber schedule");
          error.status=409;
          throw error;
        }
        const barberId=chosenSlot.barberId;
        const endAt=chosenSlot.endAt;
        const result = await client.query(
          `INSERT INTO appointments(id,salon_id,branch_id,customer_id,customer_name,barber_id,starts_at,ends_at,status,service_ids,
             offer_id,offer_price_inr,offer_snapshot)
           VALUES (COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT(id) DO NOTHING RETURNING *`,
          [record.id || "",record.salonId,branchId,record.customerId || null,record.customer || record.customerName || null,
            barberId,start,endAt,record.status || "requested",serviceIds,record.offerId || null,offerPriceInr,offerSnapshot]);
        if (!result.rowCount) { const error=new Error("Duplicate appointment"); error.status=409; throw error; }
        const appointment=result.rows[0];
        if (record.paymentPending) {
          await client.query(
            `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
             VALUES(gen_random_uuid(),$1,$2,'appointment_payment_reserved','appointment',$3,$4)`,
            [record.salonId,record.actorId||record.customerId||null,appointment.id,{expiresInMinutes:10}],
          );
          return appointment;
        }
        const visit=await client.query(
          `INSERT INTO visits(id,salon_id,branch_id,appointment_id,customer_id,customer_name,channel,status,assigned_barber_id,appointment_at,physical_checked_in,
             offer_id,offer_price_inr,offer_snapshot)
           VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'appointment','requested',$6,$7,false,$8,$9,$10) RETURNING id,branch_id`,
          [record.salonId,branchId,appointment.id,record.customerId||null,record.customer||record.customerName||null,
            barberId,start,record.offerId||null,offerPriceInr,offerSnapshot]);
        for (const serviceId of serviceIds)
          await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES($1,$2)",[visit.rows[0].id,serviceId]);
        const position=await client.query(
          `SELECT COALESCE(max(queue.position),0)+1 AS n
           FROM queue_entries queue JOIN visits queued ON queued.id=queue.visit_id
           WHERE queue.salon_id=$1 AND queued.branch_id IS NOT DISTINCT FROM $2`,
          [record.salonId,visit.rows[0].branch_id],
        );
        await client.query("INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES($1,$2,$3,0)",
          [visit.rows[0].id,record.salonId,position.rows[0].n]);
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'appointment_created','appointment',$3,'{}')",
          [record.salonId,record.actorId||null,appointment.id]);
        return appointment;
      }),
      cancel: (id, actorId = null) => transaction(async (client) => {
        await lockBooking(client,id);
        const {rows:[booking]}=await client.query("SELECT status FROM appointments WHERE id=$1 FOR UPDATE",[id]);
        if (["completed","no_show"].includes(booking?.status) || (await client.query("SELECT 1 FROM visits WHERE appointment_id=$1 AND status IN ('serving','paused')",[id])).rowCount)
          throw Object.assign(Error("Appointment can no longer be cancelled"),{status:409});
        const result=await client.query("UPDATE appointments SET status='cancelled',updated_at=now() WHERE id=$1 RETURNING *",[id]);
        if (!result.rowCount) { const error=new Error("Appointment not found"); error.status=404; throw error; }
        const visits=await client.query("UPDATE visits SET status='cancelled',updated_at=now() WHERE appointment_id=$1 RETURNING id",[id]);
        for (const visit of visits.rows) await client.query("DELETE FROM queue_entries WHERE visit_id=$1",[visit.id]);
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) SELECT gen_random_uuid(),salon_id,$3,'appointment_cancelled','appointment',$2,'{}' FROM appointments WHERE id=$1",[id,id,actorId]);
        return result.rows[0];
      }),
      reschedule: (id, record, actorId = null) => transaction(async (client) => {
        await lockBooking(client,id);
        const current=await client.query("SELECT * FROM appointments WHERE id=$1 FOR UPDATE",[id]);
        if (!current.rowCount) { const error=new Error("Appointment not found"); error.status=404; throw error; }
        const appointment=current.rows[0];
        if (["cancelled","completed","no_show","payment_pending"].includes(appointment.status)) {
          const error=new Error("Terminal appointments cannot be rescheduled"); error.status=409; throw error;
        }
        const start=record.startAt||record.startsAt;
        if (!start || Number.isNaN(new Date(start).getTime()) || new Date(start).getTime()<=Date.now()) {
          const error=new Error("A future start time is required"); error.status=400; throw error;
        }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`salon:${appointment.salon_id}:queue`]);
        const linkedVisits=await client.query("SELECT * FROM visits WHERE appointment_id=$1 FOR UPDATE",[id]);
        if (linkedVisits.rows.some((visit)=>visit.physical_checked_in || !["requested","on_the_way"].includes(visit.status))) {
          const error=new Error("An arrived or active visit cannot be rescheduled"); error.status=409; throw error;
        }
        const serviceIds=record.serviceIds || appointment.service_ids || [];
        if (!serviceIds.length || new Set(serviceIds).size!==serviceIds.length) {
          const error=new Error("One or more unique service ids are required"); error.status=400; throw error;
        }
        const branchId=record.branchId||appointment.branch_id||null;
        if (branchId!==appointment.branch_id) throw Object.assign(Error("Reschedule within the original branch"),{status:409});
        const sameServices=serviceIds.length===appointment.service_ids?.length && serviceIds.every(id=>appointment.service_ids.includes(id));
        if (!sameServices && (appointment.offer_id || (await client.query("SELECT 1 FROM payment_attempts WHERE appointment_id=$1",[id])).rowCount))
          throw Object.assign(Error("Preserve the original booked services"),{status:409});
        const barberId=Object.hasOwn(record,"barberId") ? record.barberId||null : appointment.barber_id;
        const bookingDate=await client.query(
          `SELECT to_char(($3::timestamptz AT TIME ZONE COALESCE(branch.timezone,salon.timezone))::date,'YYYY-MM-DD') AS date
           FROM salons salon
           LEFT JOIN salon_branches branch ON branch.id=$2 AND branch.salon_id=salon.id
           WHERE salon.id=$1`,
          [appointment.salon_id,branchId,start],
        );
        if (!bookingDate.rowCount) { const error=new Error("Salon not found"); error.status=404; throw error; }
        const availability=await availableAppointmentSlots(client,{
          salonId:appointment.salon_id,branchId,serviceIds,barberId,date:bookingDate.rows[0].date,excludeAppointmentId:id,booked:appointment.service_snapshot||[],
        });
        const requestedStart=new Date(start).getTime();
        const slot=availability.slots.find((item)=>new Date(item.startAt).getTime()===requestedStart);
        if (!slot) { const error=new Error("Appointment slot is unavailable or outside the barber schedule"); error.status=409; throw error; }

        const updated=await client.query(
          `UPDATE appointments SET branch_id=$2,barber_id=$3,starts_at=$4,ends_at=$5,service_ids=$6,updated_at=now()
           WHERE id=$1 RETURNING *`,
          [id,availability.branchId,slot.barberId,slot.startAt,slot.endAt,serviceIds],
        );
        for (const visit of linkedVisits.rows) {
          await client.query(
            "UPDATE visits SET branch_id=$2,assigned_barber_id=$3,appointment_at=$4,metadata=metadata-'lifecycle',status='requested',called_at=NULL,turn_alert_at=NULL,last_eta=NULL,updated_at=now() WHERE id=$1",
            [visit.id,availability.branchId,slot.barberId,slot.startAt],
          );
          await enqueue(client,{...visit,branch_id:availability.branchId});
          if (sameServices) continue;
          await client.query("DELETE FROM visit_services WHERE visit_id=$1",[visit.id]);
          for (const serviceId of serviceIds) {
            await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES($1,$2)",[visit.id,serviceId]);
          }
        }
        await client.query(
          "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'appointment_rescheduled','appointment',$3,$4)",
          [appointment.salon_id,actorId,id,{previousStartAt:appointment.starts_at,newStartAt:slot.startAt,barberId:slot.barberId}],
        );
        return updated.rows[0];
      }),
      setStatus: (id,status,actorId = null) => transaction(async (client) => {
        await lockBooking(client,id);
        if (status==="no_show") throw Object.assign(Error("Unclaimed appointments close automatically"),{status:409});
        const current=await client.query("SELECT status FROM appointments WHERE id=$1 FOR UPDATE",[id]);
        if (["payment_pending","completed","cancelled","no_show"].includes(current.rows[0]?.status)) {
          throw Object.assign(new Error("Appointment is terminal"),{status:409});
        }
        const result=await client.query("UPDATE appointments SET status=$2,updated_at=now() WHERE id=$1 RETURNING *",[id,status]);
        if (!result.rowCount) { const error=new Error("Appointment not found"); error.status=404; throw error; }
        if (["completed","cancelled","no_show"].includes(status)) {
          const visits=await client.query("UPDATE visits SET status=$2,updated_at=now() WHERE appointment_id=$1 RETURNING id",[id,status]);
          for (const visit of visits.rows) await client.query("DELETE FROM queue_entries WHERE visit_id=$1",[visit.id]);
        }
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'appointment_status_changed','appointment',$3,$4)",
          [result.rows[0].salon_id,actorId,id,{status}]);
        return result.rows[0];
      }),
    },
    visits: {
      listBySalon: (salonId) => pool.query("SELECT * FROM visits WHERE salon_id=$1 ORDER BY created_at", [salonId]),
      find: (id) => pool.query("SELECT * FROM visits WHERE id=$1", [id]),
      create: (record) => transaction(async (client) => {
        if (record.customerId && !(await client.query("SELECT 1 FROM users WHERE id=$1",[record.customerId])).rowCount) { const error=new Error("Customer not found"); error.status=400; throw error; }
        if (record.appointmentId && !(await client.query("SELECT 1 FROM appointments WHERE id=$1 AND salon_id=$2",[record.appointmentId,record.salonId])).rowCount) { const error=new Error("Appointment not found in salon"); error.status=400; throw error; }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`${record.salonId}:${record.customer}`]);
        const duplicate=await client.query(
          `SELECT id FROM visits WHERE salon_id=$1 AND customer_name=$2 AND (metadata->'lifecycle' ?| ARRAY['reviewedAt','needsReview']) IS NOT TRUE AND status NOT IN ('completed','cancelled','no_show') LIMIT 1`,
          [record.salonId,record.customer || record.customerName]);
        if (duplicate.rowCount) { const error=new Error("Customer already has an active visit"); error.status=409; throw error; }
        const result=await client.query(
          `INSERT INTO visits(id,salon_id,appointment_id,customer_id,customer_name,channel,status,assigned_barber_id,preferred_barber_id,appointment_at,physical_checked_in,duration_extension_minutes,metadata)
           VALUES (COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(id) DO NOTHING RETURNING *`,
          [record.id||"",record.salonId,record.appointmentId||null,record.customerId||null,record.customer||record.customerName||null,record.channel||"walk_in",record.status||"checked_in",record.assignedBarberId||null,record.preferredBarberId||null,record.appointmentAt||null,Boolean(record.physicalCheckedIn),Number(record.durationExtensionMinutes||0),record.metadata||{}]);
        if (!result.rowCount) { const error=new Error("Duplicate visit"); error.status=409; throw error; }
        for (const serviceId of record.serviceIds || (record.serviceId?[record.serviceId]:[]))
          await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",[result.rows[0].id,serviceId]);
        const queue=await client.query(
          `SELECT COALESCE(max(queue.position),0)+1 AS position
           FROM queue_entries queue JOIN visits queued ON queued.id=queue.visit_id
           WHERE queue.salon_id=$1 AND queued.branch_id IS NOT DISTINCT FROM $2`,
          [record.salonId,result.rows[0].branch_id],
        );
        await client.query("INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES ($1,$2,$3,0)",
          [result.rows[0].id,record.salonId,queue.rows[0].position]);
        await client.query("INSERT INTO audit_logs(id,salon_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'visit_created','visit',$2,'{}')",[record.salonId,result.rows[0].id]);
        return result.rows[0];
      }),
      setStatus: (id,status) => transaction(async (client) => {
        const locked=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE",[id]);
        if(locked.rowCount) validateTransition(locked.rows[0],status);
        const result=await client.query("UPDATE visits SET status=$1,updated_at=now() WHERE id=$2 RETURNING *",[status,id]);
        if (!result.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
        if (["completed","cancelled","no_show"].includes(status)) await client.query("DELETE FROM queue_entries WHERE visit_id=$1",[id]);
        await client.query("INSERT INTO audit_logs(id,salon_id,action,resource_type,resource_id,details) SELECT gen_random_uuid(),salon_id,$1,'visit',$2,'{}' FROM visits WHERE id=$2",[`status_${status}`,id]);
        return result.rows[0];
      }),
      addServices: (id,serviceIds,actorId = null) => transaction(async (client) => {
        const visit=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE",[id]);
        if (!visit.rowCount) throw Object.assign(new Error("Visit not found"),{status:404});
        const row=visit.rows[0];
        if (["completed","cancelled","no_show"].includes(row.status)) throw Object.assign(new Error("Visit is terminal"),{status:409});
        const ids=[...new Set(serviceIds)];
        const valid=await client.query(
          `SELECT id FROM services s WHERE id=ANY($1::uuid[]) AND salon_id=$2 AND active
           AND (branch_id IS NULL OR branch_id=$3)
           AND ($4::uuid IS NULL OR EXISTS (
             SELECT 1 FROM barbers b WHERE b.id=$4 AND b.active AND b.salon_id=$2
             AND (b.branch_id IS NULL OR b.branch_id=$3)
             AND (NOT EXISTS(SELECT 1 FROM barber_services WHERE barber_id=b.id)
                  OR EXISTS(SELECT 1 FROM barber_services WHERE barber_id=b.id AND service_id=s.id))))
           FOR SHARE`,[ids,row.salon_id,row.branch_id,row.assigned_barber_id]);
        if (valid.rowCount!==ids.length) throw Object.assign(new Error("Service unavailable for this visit"),{status:400});
        await client.query("INSERT INTO visit_services(visit_id,service_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING",[id,ids]);
        await checkPgVisit(client,row);
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'services_added','visit',$3,$4)",[visit.rows[0].salon_id,actorId,id,{serviceIds}]);
        return (await client.query("SELECT * FROM visits WHERE id=$1",[id])).rows[0];
      }),
    },
    queue: {
      listBySalon: (salonId) => pool.query("SELECT * FROM queue_entries WHERE salon_id=$1 ORDER BY position NULLS LAST,updated_at", [salonId]),
    },
    notifications: {
      listBySalon: (salonId) => pool.query("SELECT * FROM notifications WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO notifications(id,user_id,salon_id,type,payload) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5) RETURNING *",
        [record.id||"",record.userId||null,record.salonId||null,record.type||"general",record]),
    },
    payments: {
      listBySalon: (salonId) => pool.query("SELECT * FROM payments WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO payments(id,salon_id,customer_id,amount_inr,status,provider_ref,metadata) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7) RETURNING *",
        [record.id||"",record.salonId||null,record.customerId||null,Number(record.amount??record.amountInr??0),record.status||"pending",record.providerRef||null,record]),
      recordForCompletedVisit: (record) => transaction(async (client) => {
        const found = await client.query(
          "SELECT id,salon_id,branch_id,customer_id,status FROM visits WHERE id=$1 FOR UPDATE",
          [record.visitId],
        );
        if (!found.rowCount) {
          const error = new Error("Visit not found");
          error.status = 404;
          throw error;
        }
        const visit = found.rows[0];
        if (visit.status !== "completed") {
          const error = new Error("Payment can only be recorded for a completed visit");
          error.status = 409;
          throw error;
        }
        const duplicate = await client.query(
          `SELECT p.payment_attempt_id, a.remaining_paise, a.status AS attempt_status
           FROM payments p LEFT JOIN payment_attempts a ON a.id=p.payment_attempt_id
           WHERE p.visit_id=$1 AND p.status='paid' FOR UPDATE OF p`,
          [record.visitId],
        );
        const prior = duplicate.rows[0];
        if (duplicate.rowCount && (duplicate.rowCount !== 1 || prior.attempt_status !== "captured"
          || Number(prior.remaining_paise) <= 0 || Math.round(record.amount * 100) !== Number(prior.remaining_paise))) {
          const error = new Error("A payment is already recorded for this visit. Only the exact outstanding balance can be collected.");
          error.status = 409;
          throw error;
        }
        const payment = await client.query(
          `INSERT INTO payments(
             id,salon_id,branch_id,visit_id,customer_id,amount_inr,status,payment_method,metadata
           ) VALUES($1,$2,$3,$4,$5,$6,'paid',$7,$8) RETURNING *`,
          [record.id,visit.salon_id,visit.branch_id,visit.id,visit.customer_id,record.amount,record.method,
            { source: "manual_visit_recording" }],
        );
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'visit_payment_recorded','visit',$3,$4)`,
          [visit.salon_id,record.actorId,visit.id,{ paymentId: payment.rows[0].id, amount: record.amount, method: record.method }],
        );
        return payment;
      }),
    },
    subscriptions: {
      listBySalon: (salonId) => pool.query("SELECT * FROM subscriptions WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO subscriptions(id,salon_id,plan_id,status,starts_at,ends_at) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6) RETURNING *",
        [record.id||"",record.salonId,record.planId||null,record.status||"pending",record.startsAt||null,record.endsAt||null]),
    },
    reviews: {
      listBySalon: (salonId) => pool.query("SELECT * FROM reviews WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO reviews(id,salon_id,customer_id,rating,comment,source_json) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6) RETURNING *",
        [record.id||"",record.salonId,record.customerId||null,Number(record.rating),record.comment||null,record]),
      createForCompletedVisit: (record) => transaction(async (client) => {
        const found = await client.query(
          "SELECT id,salon_id,customer_id,status FROM visits WHERE id=$1 FOR UPDATE",
          [record.visitId],
        );
        if (!found.rowCount) {
          const error = new Error("Visit not found");
          error.status = 404;
          throw error;
        }
        const visit = found.rows[0];
        if (visit.customer_id !== record.customerId) {
          const error = new Error("Forbidden");
          error.status = 403;
          throw error;
        }
        if (visit.status !== "completed") {
          const error = new Error("Only completed visits can be reviewed");
          error.status = 409;
          throw error;
        }
        const existing = await client.query(
          "SELECT 1 FROM reviews WHERE customer_id=$1 AND visit_id=$2",
          [record.customerId, record.visitId],
        );
        if (existing.rowCount) {
          const error = new Error("This visit has already been reviewed");
          error.status = 409;
          throw error;
        }
        const created = await client.query(
          `INSERT INTO reviews(id,salon_id,customer_id,visit_id,rating,comment,verified,source_json)
           VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,true,$6) RETURNING *`,
          [
            visit.salon_id,
            record.customerId,
            record.visitId,
            record.rating,
            record.comment,
            { visitId: record.visitId, rating: record.rating, comment: record.comment },
          ],
        );
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'verified_review_created','review',$3,$4)`,
          [visit.salon_id, record.customerId, created.rows[0].id, { visitId: record.visitId }],
        );
        return created;
      }),
    },
    complaints: {
      listBySalon: (salonId) => pool.query("SELECT * FROM complaints WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO complaints(id,salon_id,customer_id,status,details,source_json) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6) RETURNING *",
        [record.id||"",record.salonId||null,record.customerId||null,record.status||"open",record.details||record.description||null,record]),
    },
    auditLogs: {
      listBySalon: (salonId) => pool.query("SELECT * FROM audit_logs WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
    },
    close: () => pool.end(),
  };
}
