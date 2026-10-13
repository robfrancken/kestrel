--
-- PostgreSQL database dump
--

\restrict nBzIuUqDFuy6KJUvcaNXkiXtkfNkDIejYyslNKDGcDSrslMwty5kuL2IiwiJXaj

-- Dumped from database version 18.6 (Debian 18.6-1.pgdg13+2)
-- Dumped by pg_dump version 18.6 (Debian 18.6-1.pgdg13+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: suite_other; Type: SCHEMA; Schema: -; Owner: postgres
--

CREATE SCHEMA suite_other;


ALTER SCHEMA suite_other OWNER TO postgres;

--
-- Name: suite_mood; Type: TYPE; Schema: public; Owner: postgres
--

CREATE TYPE public.suite_mood AS ENUM (
    'sad',
    'ok',
    'happy'
);


ALTER TYPE public.suite_mood OWNER TO postgres;

--
-- Name: suite_atomic(integer, integer); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.suite_atomic(a integer, b integer) RETURNS integer
    LANGUAGE sql
    BEGIN ATOMIC
 SELECT
         CASE
             WHEN (a > b) THEN a
             ELSE b
         END AS b;
END;


ALTER FUNCTION public.suite_atomic(a integer, b integer) OWNER TO postgres;

--
-- Name: suite_fn(integer); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.suite_fn(x integer) RETURNS integer
    LANGUAGE plpgsql
    AS $_$
BEGIN
  -- a comment; inside the body
  IF x > 0 THEN
    RETURN x * 2;
  END IF;
  RETURN 'a;b'::text = 'x' AND $tag$ nested $tag$ = 'y';
END;
$_$;


ALTER FUNCTION public.suite_fn(x integer) OWNER TO postgres;

--
-- Name: suite_proc(integer); Type: PROCEDURE; Schema: public; Owner: postgres
--

CREATE PROCEDURE public.suite_proc(IN n integer)
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO suite_nokey VALUES (n, 'x;y');
END
$$;


ALTER PROCEDURE public.suite_proc(IN n integer) OWNER TO postgres;

--
-- Name: suite_trg_fn(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.suite_trg_fn() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN NEW.total := coalesce(NEW.total, 0); RETURN NEW; END $$;


ALTER FUNCTION public.suite_trg_fn() OWNER TO postgres;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: suite_customers; Type: TABLE; Schema: suite_other; Owner: postgres
--

CREATE TABLE suite_other.suite_customers (
    id integer NOT NULL,
    name text
);


ALTER TABLE suite_other.suite_customers OWNER TO postgres;

--
-- Name: Weird "Name" Tbl; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public."Weird ""Name"" Tbl" (
    "Spaced Col" text,
    "ünï;cödé" integer
);


ALTER TABLE public."Weird ""Name"" Tbl" OWNER TO postgres;

--
-- Name: suite_customers; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.suite_customers (
    id integer NOT NULL,
    email text NOT NULL,
    note text,
    mood public.suite_mood DEFAULT 'ok'::public.suite_mood
);


ALTER TABLE public.suite_customers OWNER TO postgres;

--
-- Name: TABLE suite_customers; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.suite_customers IS 'Customers; with a semicolon and ''quotes''';


--
-- Name: COLUMN suite_customers.email; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.suite_customers.email IS 'E-mail -- not a comment /* nor this */';


--
-- Name: suite_orders; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.suite_orders (
    id integer NOT NULL,
    customer_id integer NOT NULL,
    total numeric(10,2),
    placed_at timestamp with time zone DEFAULT now(),
    CONSTRAINT suite_orders_total_check CHECK ((total >= (0)::numeric))
);


ALTER TABLE public.suite_orders OWNER TO postgres;

--
-- Name: suite_matview; Type: MATERIALIZED VIEW; Schema: public; Owner: postgres
--

CREATE MATERIALIZED VIEW public.suite_matview AS
 SELECT customer_id,
    sum(total) AS total
   FROM public.suite_orders
  GROUP BY customer_id
  WITH NO DATA;


ALTER MATERIALIZED VIEW public.suite_matview OWNER TO postgres;

--
-- Name: suite_nokey; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.suite_nokey (
    a integer,
    b text
);


ALTER TABLE public.suite_nokey OWNER TO postgres;

--
-- Name: suite_orders_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.suite_orders_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.suite_orders_id_seq OWNER TO postgres;

--
-- Name: suite_orders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.suite_orders_id_seq OWNED BY public.suite_orders.id;


--
-- Name: suite_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.suite_seq
    START WITH 10
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.suite_seq OWNER TO postgres;

--
-- Name: suite_view; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.suite_view AS
 SELECT id,
    email
   FROM public.suite_customers
  WHERE (note <> ';'::text);


ALTER VIEW public.suite_view OWNER TO postgres;

--
-- Name: suite_orders id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.suite_orders ALTER COLUMN id SET DEFAULT nextval('public.suite_orders_id_seq'::regclass);


--
-- Data for Name: suite_customers; Type: TABLE DATA; Schema: suite_other; Owner: postgres
--

COPY suite_other.suite_customers (id, name) FROM stdin;
1	other
\.


--
-- Data for Name: Weird "Name" Tbl; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public."Weird ""Name"" Tbl" ("Spaced Col", "ünï;cödé") FROM stdin;
x;y	1
\.


--
-- Data for Name: suite_customers; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.suite_customers (id, email, note, mood) FROM stdin;
1	a@example.com	tab\there; and a \\ backslash	happy
2	b@example.com	it's; fine	sad
3	c@example.com	\N	ok
\.


--
-- Data for Name: suite_nokey; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.suite_nokey (a, b) FROM stdin;
5	multi\nline;\n\\.\nnot the end
\.


--
-- Data for Name: suite_orders; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.suite_orders (id, customer_id, total, placed_at) FROM stdin;
1	1	10.50	2026-10-09 10:38:17.218801+00
2	2	20.00	2026-10-09 10:38:17.218801+00
3	3	0.00	2026-10-09 10:38:17.218801+00
\.


--
-- Name: suite_orders_id_seq; Type: SEQUENCE SET; Schema: public; Owner: postgres
--

SELECT pg_catalog.setval('public.suite_orders_id_seq', 3, true);


--
-- Name: suite_seq; Type: SEQUENCE SET; Schema: public; Owner: postgres
--

SELECT pg_catalog.setval('public.suite_seq', 10, false);


--
-- Name: suite_customers suite_customers_pkey; Type: CONSTRAINT; Schema: suite_other; Owner: postgres
--

ALTER TABLE ONLY suite_other.suite_customers
    ADD CONSTRAINT suite_customers_pkey PRIMARY KEY (id);


--
-- Name: suite_customers suite_customers_email_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.suite_customers
    ADD CONSTRAINT suite_customers_email_key UNIQUE (email);


--
-- Name: suite_customers suite_customers_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.suite_customers
    ADD CONSTRAINT suite_customers_pkey PRIMARY KEY (id);


--
-- Name: suite_orders suite_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.suite_orders
    ADD CONSTRAINT suite_orders_pkey PRIMARY KEY (id);


--
-- Name: suite_orders_cust_placed; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX suite_orders_cust_placed ON public.suite_orders USING btree (customer_id, placed_at);


--
-- Name: suite_nokey suite_nokey_log; Type: RULE; Schema: public; Owner: postgres
--

CREATE RULE suite_nokey_log AS
    ON DELETE TO public.suite_nokey DO ( INSERT INTO public.suite_nokey (a, b)
  VALUES (0, 'deleted'::text);
 INSERT INTO public.suite_nokey (a, b)
  VALUES (1, 'twice'::text);
);


--
-- Name: suite_orders suite_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER suite_trg BEFORE INSERT ON public.suite_orders FOR EACH ROW EXECUTE FUNCTION public.suite_trg_fn();


--
-- Name: suite_orders suite_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.suite_orders
    ADD CONSTRAINT suite_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.suite_customers(id) ON DELETE CASCADE;


--
-- Name: suite_matview; Type: MATERIALIZED VIEW DATA; Schema: public; Owner: postgres
--

REFRESH MATERIALIZED VIEW public.suite_matview;


--
-- PostgreSQL database dump complete
--

\unrestrict nBzIuUqDFuy6KJUvcaNXkiXtkfNkDIejYyslNKDGcDSrslMwty5kuL2IiwiJXaj

