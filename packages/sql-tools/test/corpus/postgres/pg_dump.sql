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
-- Name: ft_other; Type: SCHEMA; Schema: -; Owner: postgres
--

CREATE SCHEMA ft_other;


ALTER SCHEMA ft_other OWNER TO postgres;

--
-- Name: ft_mood; Type: TYPE; Schema: public; Owner: postgres
--

CREATE TYPE public.ft_mood AS ENUM (
    'sad',
    'ok',
    'happy'
);


ALTER TYPE public.ft_mood OWNER TO postgres;

--
-- Name: ft_atomic(integer, integer); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.ft_atomic(a integer, b integer) RETURNS integer
    LANGUAGE sql
    BEGIN ATOMIC
 SELECT
         CASE
             WHEN (a > b) THEN a
             ELSE b
         END AS b;
END;


ALTER FUNCTION public.ft_atomic(a integer, b integer) OWNER TO postgres;

--
-- Name: ft_fn(integer); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.ft_fn(x integer) RETURNS integer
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


ALTER FUNCTION public.ft_fn(x integer) OWNER TO postgres;

--
-- Name: ft_proc(integer); Type: PROCEDURE; Schema: public; Owner: postgres
--

CREATE PROCEDURE public.ft_proc(IN n integer)
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO ft_nokey VALUES (n, 'x;y');
END
$$;


ALTER PROCEDURE public.ft_proc(IN n integer) OWNER TO postgres;

--
-- Name: ft_trg_fn(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.ft_trg_fn() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN NEW.total := coalesce(NEW.total, 0); RETURN NEW; END $$;


ALTER FUNCTION public.ft_trg_fn() OWNER TO postgres;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: ft_customers; Type: TABLE; Schema: ft_other; Owner: postgres
--

CREATE TABLE ft_other.ft_customers (
    id integer NOT NULL,
    name text
);


ALTER TABLE ft_other.ft_customers OWNER TO postgres;

--
-- Name: Weird "Name" Tbl; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public."Weird ""Name"" Tbl" (
    "Spaced Col" text,
    "ünï;cödé" integer
);


ALTER TABLE public."Weird ""Name"" Tbl" OWNER TO postgres;

--
-- Name: ft_customers; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.ft_customers (
    id integer NOT NULL,
    email text NOT NULL,
    note text,
    mood public.ft_mood DEFAULT 'ok'::public.ft_mood
);


ALTER TABLE public.ft_customers OWNER TO postgres;

--
-- Name: TABLE ft_customers; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.ft_customers IS 'Customers; with a semicolon and ''quotes''';


--
-- Name: COLUMN ft_customers.email; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.ft_customers.email IS 'E-mail -- not a comment /* nor this */';


--
-- Name: ft_orders; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.ft_orders (
    id integer NOT NULL,
    customer_id integer NOT NULL,
    total numeric(10,2),
    placed_at timestamp with time zone DEFAULT now(),
    CONSTRAINT ft_orders_total_check CHECK ((total >= (0)::numeric))
);


ALTER TABLE public.ft_orders OWNER TO postgres;

--
-- Name: ft_matview; Type: MATERIALIZED VIEW; Schema: public; Owner: postgres
--

CREATE MATERIALIZED VIEW public.ft_matview AS
 SELECT customer_id,
    sum(total) AS total
   FROM public.ft_orders
  GROUP BY customer_id
  WITH NO DATA;


ALTER MATERIALIZED VIEW public.ft_matview OWNER TO postgres;

--
-- Name: ft_nokey; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.ft_nokey (
    a integer,
    b text
);


ALTER TABLE public.ft_nokey OWNER TO postgres;

--
-- Name: ft_orders_id_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.ft_orders_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.ft_orders_id_seq OWNER TO postgres;

--
-- Name: ft_orders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: postgres
--

ALTER SEQUENCE public.ft_orders_id_seq OWNED BY public.ft_orders.id;


--
-- Name: ft_seq; Type: SEQUENCE; Schema: public; Owner: postgres
--

CREATE SEQUENCE public.ft_seq
    START WITH 10
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.ft_seq OWNER TO postgres;

--
-- Name: ft_view; Type: VIEW; Schema: public; Owner: postgres
--

CREATE VIEW public.ft_view AS
 SELECT id,
    email
   FROM public.ft_customers
  WHERE (note <> ';'::text);


ALTER VIEW public.ft_view OWNER TO postgres;

--
-- Name: ft_orders id; Type: DEFAULT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.ft_orders ALTER COLUMN id SET DEFAULT nextval('public.ft_orders_id_seq'::regclass);


--
-- Data for Name: ft_customers; Type: TABLE DATA; Schema: ft_other; Owner: postgres
--

COPY ft_other.ft_customers (id, name) FROM stdin;
1	other
\.


--
-- Data for Name: Weird "Name" Tbl; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public."Weird ""Name"" Tbl" ("Spaced Col", "ünï;cödé") FROM stdin;
x;y	1
\.


--
-- Data for Name: ft_customers; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.ft_customers (id, email, note, mood) FROM stdin;
1	a@example.com	tab\there; and a \\ backslash	happy
2	b@example.com	it's; fine	sad
3	c@example.com	\N	ok
\.


--
-- Data for Name: ft_nokey; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.ft_nokey (a, b) FROM stdin;
5	multi\nline;\n\\.\nnot the end
\.


--
-- Data for Name: ft_orders; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.ft_orders (id, customer_id, total, placed_at) FROM stdin;
1	1	10.50	2026-10-09 10:38:17.218801+00
2	2	20.00	2026-10-09 10:38:17.218801+00
3	3	0.00	2026-10-09 10:38:17.218801+00
\.


--
-- Name: ft_orders_id_seq; Type: SEQUENCE SET; Schema: public; Owner: postgres
--

SELECT pg_catalog.setval('public.ft_orders_id_seq', 3, true);


--
-- Name: ft_seq; Type: SEQUENCE SET; Schema: public; Owner: postgres
--

SELECT pg_catalog.setval('public.ft_seq', 10, false);


--
-- Name: ft_customers ft_customers_pkey; Type: CONSTRAINT; Schema: ft_other; Owner: postgres
--

ALTER TABLE ONLY ft_other.ft_customers
    ADD CONSTRAINT ft_customers_pkey PRIMARY KEY (id);


--
-- Name: ft_customers ft_customers_email_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.ft_customers
    ADD CONSTRAINT ft_customers_email_key UNIQUE (email);


--
-- Name: ft_customers ft_customers_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.ft_customers
    ADD CONSTRAINT ft_customers_pkey PRIMARY KEY (id);


--
-- Name: ft_orders ft_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.ft_orders
    ADD CONSTRAINT ft_orders_pkey PRIMARY KEY (id);


--
-- Name: ft_orders_cust_placed; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX ft_orders_cust_placed ON public.ft_orders USING btree (customer_id, placed_at);


--
-- Name: ft_nokey ft_nokey_log; Type: RULE; Schema: public; Owner: postgres
--

CREATE RULE ft_nokey_log AS
    ON DELETE TO public.ft_nokey DO ( INSERT INTO public.ft_nokey (a, b)
  VALUES (0, 'deleted'::text);
 INSERT INTO public.ft_nokey (a, b)
  VALUES (1, 'twice'::text);
);


--
-- Name: ft_orders ft_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER ft_trg BEFORE INSERT ON public.ft_orders FOR EACH ROW EXECUTE FUNCTION public.ft_trg_fn();


--
-- Name: ft_orders ft_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.ft_orders
    ADD CONSTRAINT ft_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.ft_customers(id) ON DELETE CASCADE;


--
-- Name: ft_matview; Type: MATERIALIZED VIEW DATA; Schema: public; Owner: postgres
--

REFRESH MATERIALIZED VIEW public.ft_matview;


--
-- PostgreSQL database dump complete
--

\unrestrict nBzIuUqDFuy6KJUvcaNXkiXtkfNkDIejYyslNKDGcDSrslMwty5kuL2IiwiJXaj

